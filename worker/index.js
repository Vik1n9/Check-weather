// Cloudflare Worker: serves docs/ as the site and keeps the data fresh.
// A Cron Trigger collects the weather hourly and the stream and the warnings every
// 10 minutes into KV; /data/*.json is answered from there. A second trigger looks for
// earthquakes every few minutes. See wrangler.jsonc and the README for deployment.
import { collect } from "../scripts/collect.mjs";
import { checkBackups, getPower, getQuakes, QUAKE_CRON } from "../scripts/sources.mjs";

// The free plan allows 10 ms of CPU time per run, and one run for every source took
// 13-34 ms (2026-12-30). So each run asks only some of them. The minutes are in
// wrangler.jsonc; one cron expression, because an account can have five in total.
// The runs are two minutes apart, as each one rewrites the summary of the one before.
// Each step has the age past which it missed its cron runs (or has not run yet).
const OVERDUE_MS = {
  weather: 90 * 60_000, // minute 30
  water: 25 * 60_000, // minutes 2, 12, ... 52
  warnings: 25 * 60_000, // minutes 4, 14, ... 54
};
const stepAt = (minute) => ({ 0: "weather", 2: "water" })[minute % 10] ?? "warnings";
// Once an hour is enough for the copy of the power data in the summary (power.json is
// newer) and for the stream history; more would use up the daily KV writes.
const isHourly = (minute) => minute >= 30 && minute < 40;

const QUAKES = "quakes.json";
const QUAKE_BACKUPS = "quake-backups.json";
const POWER = "power.json";

// Runs one step and merges it into the stored summary. The metadata holds the time
// of the last run of each step.
async function refresh(env, step, hourly = true) {
  const parts = step === "warnings" && hourly ? ["warnings", "power"] : [step];
  const { value: previous, metadata } = await env.DATA.getWithMetadata("summary.json", "json");
  const save = ({ summary }) => env.DATA.put("summary.json", JSON.stringify(summary), {
    metadata: { steps: { ...metadata?.steps, [step]: Date.now() } },
  });
  if (step !== "water" || !hourly) return save(await collect(previous ?? {}, [], parts));

  // The very first run starts from the history committed with the site.
  const history = await env.DATA.get("water-history.json", "json")
    ?? await (await env.ASSETS.fetch("https://assets.local/data/water-history.json")).json();
  const next = await collect(previous ?? {}, history, parts);
  await Promise.all([save(next), env.DATA.put("water-history.json", JSON.stringify(next.history))]);
}

// On failure the stored result stays; its checkedAt tells the page how old it is.
async function checkQuakes(env) {
  const previous = await env.DATA.get(QUAKES, "json");
  const next = await getQuakes(previous);
  await env.DATA.put(QUAKES, JSON.stringify(next));
  // A separate key keeps this to one write per key; backup failures stay isolated.
  try {
    const old = await env.DATA.get(QUAKE_BACKUPS, "json");
    const backups = await checkBackups(old);
    if (backups !== old) await env.DATA.put(QUAKE_BACKUPS, JSON.stringify(backups));
  } catch (error) {
    console.warn(`[quake] backups: ${error.message}`);
  }
}

// Every 10 minutes inside the 5-minute quake run. A failure keeps the stored value.
async function refreshPower(env) {
  try {
    const power = await getPower();
    await env.DATA.put(POWER, JSON.stringify(power));
  } catch (error) {
    console.warn(`[power] ${error.message}`);
  }
}

export default {
  async scheduled(controller, env) {
    const minute = new Date(controller.scheduledTime).getUTCMinutes();
    if (controller.cron !== QUAKE_CRON) {
      await refresh(env, stepAt(minute), isHourly(minute));
      return;
    }
    const tasks = [checkQuakes(env)];
    if (minute % 10 === 5) tasks.push(refreshPower(env));
    const results = await Promise.allSettled(tasks);
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected")
        console.error(`[${index === 0 ? "quake" : "power"}] ${result.reason?.message}`);
    }
    // A failed earthquake check must fail the run, after the power task has ended.
    if (results[0].status === "rejected") throw results[0].reason;
  },

  // Only /data/* reaches the Worker (run_worker_first); the rest is static.
  async fetch(request, env, ctx) {
    const file = new URL(request.url).pathname.slice("/data/".length);
    if (file !== "summary.json" && file !== "water-history.json" && file !== QUAKES && file !== QUAKE_BACKUPS && file !== POWER) {
      // Notably radar.png: the committed copy is old and must not pass for current.
      return new Response("Not found", { status: 404 });
    }
    const { value, metadata } = await env.DATA.getWithMetadata(file);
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
