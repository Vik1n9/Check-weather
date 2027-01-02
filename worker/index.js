// Cloudflare Worker: serves docs/ as the site and keeps the data fresh.
// A Cron Trigger collects the weather hourly and the stream and the warnings every
// 10 minutes into KV; /data/*.json is answered from there. A second trigger looks for
// earthquakes every few minutes. See wrangler.jsonc and the README for deployment.
import { collect } from "../scripts/collect.mjs";
import { checkBackups, getPower, getQuakes, QUAKE_CRON } from "../scripts/sources.mjs";
import { putIfChanged } from "./kv.js";

// The free plan allows 10 ms of CPU time per run, and one run for every source took
// 13-34 ms (2026-12-30). So each run asks only some of them. The minutes are in
// wrangler.jsonc; one cron expression, because an account can have five in total.
// The runs are two minutes apart, as each one rewrites the summary of the one before.
// Each step has the age past which it missed its cron runs (or has not run yet). An
// unchanged 10-minute step is stored every 20 minutes only (RENEW_SUMMARY_MS).
const OVERDUE_MS = {
  weather: 90 * 60_000, // minute 30
  water: 35 * 60_000, // minutes 2, 12, ... 52
  warnings: 35 * 60_000, // minutes 4, 14, ... 54
};
const stepAt = (minute) => ({ 0: "weather", 2: "water" })[minute % 10] ?? "warnings";
// Once an hour is enough for the copy of the power data in the summary (quakes.json has
// a newer one) and for the stream history; more would use up the daily KV writes.
const isHourly = (minute) => minute >= 30 && minute < 40;

const QUAKES = "quakes.json";
const QUAKE_BACKUPS = "quake-backups.json";
// Until 2027-01 the power data had its own key. It is part of quakes.json now; the old
// key is no longer written, only read while quakes.json has no power data yet.
const POWER = "power.json";

// Unchanged data is written again after this time, because the page judges by the
// stored checkedAt whether the checks still run (QUAKE_LATE_MS and WARNINGS_LATE_MS in
// docs/app.js). One minute less than a multiple of the interval, as runs start late.
const RENEW_SUMMARY_MS = 19 * 60_000;
const RENEW_QUAKES_MS = 14 * 60_000;
const isOlder = (time, ms) => !(Date.now() - time < ms);

// Runs one step and merges it into the stored summary. The metadata holds the time
// of the last run of each step that was written.
async function refresh(env, step, hourly = true) {
  const parts = step === "warnings" && hourly ? ["warnings", "power"] : [step];
  const { value: previous, metadata } = await env.DATA.getWithMetadata("summary.json", "json");
  const save = ({ summary }) => putIfChanged(env.DATA, "summary.json", summary, {
    stored: metadata,
    metadata: { steps: { ...metadata?.steps, [step]: Date.now() } },
    force: isOlder(metadata?.steps?.[step], RENEW_SUMMARY_MS),
  });
  if (step !== "water" || !hourly) return save(await collect(previous ?? {}, [], parts));

  // The very first run starts from the history committed with the site.
  const history = await env.DATA.get("water-history.json", "json")
    ?? await (await env.ASSETS.fetch("https://assets.local/data/water-history.json")).json();
  const next = await collect(previous ?? {}, history, parts);
  await Promise.all([save(next), putIfChanged(env.DATA, "water-history.json", next.history)]);
}

// The earthquakes, and every 10 minutes the power data in the same write. If one of
// them fails, its stored value stays; checkedAt tells the page how old it is.
async function refreshQuakes(env, withPower) {
  const { value: previous, metadata } = await env.DATA.getWithMetadata(QUAKES, "json");
  const [quakes, power] = await Promise.allSettled([getQuakes(previous), withPower ? getPower() : null]);
  if (power.status === "rejected") console.warn(`[power] ${power.reason?.message}`);
  const { items, checkedAt } = quakes.value ?? previous ?? { items: [], checkedAt: null };
  const next = { items, checkedAt, power: power.value ?? previous?.power };
  await putIfChanged(env.DATA, QUAKES, next, {
    stored: metadata,
    force: isOlder(metadata?.writtenAt, RENEW_QUAKES_MS),
  });
  // A failed earthquake check must fail the run, after the power data is stored.
  if (quakes.status === "rejected") throw quakes.reason;
}

// A separate key and its own errors: a broken backup must not stop the main check.
async function refreshBackups(env) {
  try {
    const old = await env.DATA.get(QUAKE_BACKUPS, "json");
    const backups = await checkBackups(old);
    // The times are the whole content here, so none is ignored.
    if (backups !== old) await putIfChanged(env.DATA, QUAKE_BACKUPS, backups, { ignore: [] });
  } catch (error) {
    console.warn(`[quake] backups: ${error.message}`);
  }
}

// Pages opened before the change still ask for power.json.
async function readPower(env) {
  const quakes = await env.DATA.get(QUAKES, "json");
  return quakes?.power ? JSON.stringify(quakes.power) : env.DATA.get(POWER);
}

export default {
  async scheduled(controller, env) {
    const minute = new Date(controller.scheduledTime).getUTCMinutes();
    if (controller.cron !== QUAKE_CRON) {
      await refresh(env, stepAt(minute), isHourly(minute));
      return;
    }
    try {
      await refreshQuakes(env, minute % 10 === 5);
    } catch (error) {
      console.error(`[quake] ${error.message}`);
      throw error;
    }
    await refreshBackups(env);
  },

  // Only /data/* reaches the Worker (run_worker_first); the rest is static.
  async fetch(request, env, ctx) {
    const file = new URL(request.url).pathname.slice("/data/".length);
    if (file !== "summary.json" && file !== "water-history.json" && file !== QUAKES && file !== QUAKE_BACKUPS && file !== POWER) {
      // Notably radar.png: the committed copy is old and must not pass for current.
      return new Response("Not found", { status: 404 });
    }
    const { value, metadata } = file === POWER
      ? { value: await readPower(env) }
      : await env.DATA.getWithMetadata(file);
    if (file === "summary.json") {
      // One step per request; the page asks again within a minute.
      const overdue = Object.keys(OVERDUE_MS).find((step) => !(Date.now() - metadata?.steps?.[step] < OVERDUE_MS[step]));
      if (overdue) ctx.waitUntil(refresh(env, overdue));
    }
    if (value == null && (file === QUAKES || file === QUAKE_BACKUPS || file === POWER))
      return new Response("Not found", { status: 404 });
    if (value == null) return env.ASSETS.fetch(request);
    return new Response(value, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  },
};
