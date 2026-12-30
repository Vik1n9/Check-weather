// Cloudflare Worker: serves docs/ as the site and keeps the data fresh.
// A Cron Trigger collects every source hourly into KV; /data/*.json is answered
// from there. A second trigger looks for earthquakes every few minutes, as an hour
// would be too late for those. See wrangler.jsonc and the README for deployment.
import { collect } from "../scripts/collect.mjs";
import { checkBackups, getCameraSnapshot, getPower, getQuakes, getReservoir, QUAKE_CRON } from "../scripts/sources.mjs";

// Data older than this means a cron run was missed (or none has happened yet).
const OVERDUE_MS = 90 * 60_000;

const CAMERA = "camera.jpg";
const QUAKES = "quakes.json";
const QUAKE_BACKUPS = "quake-backups.json";
const POWER = "power.json";
const RESERVOIR = "reservoir.json";
const RESERVOIR_REFRESH_MS = 6 * 3600_000; // the level changes slowly
const RESERVOIR_RETRY_MS = 15 * 60_000; // one KV write per try, so not on every read

// Stores one still of the station camera per run. Returns its time, or null when
// the camera was out of reach; the page then loads the camera directly instead.
async function saveSnapshot(env, url) {
  if (!url) return null;
  try {
    const { type, body } = await getCameraSnapshot(url);
    await env.DATA.put(CAMERA, body, { metadata: { type } });
    return new Date().toISOString();
  } catch (error) {
    console.warn(`[camera] ${error.message}`);
    return null;
  }
}

async function refresh(env) {
  const [previous, history] = await Promise.all([
    env.DATA.get("summary.json", "json"),
    env.DATA.get("water-history.json", "json"),
  ]);
  // The very first run starts from the history committed with the site.
  const seed = history ?? (await (await env.ASSETS.fetch("https://assets.local/data/water-history.json")).json());
  const next = await collect(previous ?? {}, seed);
  if (next.summary.water) next.summary.water.snapshotAt = await saveSnapshot(env, next.summary.water.imageUrl);
  await Promise.all([
    env.DATA.put("summary.json", JSON.stringify(next.summary), { metadata: { at: Date.now() } }),
    env.DATA.put("water-history.json", JSON.stringify(next.history)),
  ]);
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

// Started by a reader, not by cron: the source often refuses or cuts off requests
// from abroad, and a read by the TV in Taiwan runs in a data centre nearby.
async function refreshReservoir(env, stored, metadata, colo) {
  let value = stored ?? "null";
  let checkedAt = metadata?.checkedAt ?? 0;
  try {
    value = JSON.stringify(await getReservoir());
    checkedAt = Date.now();
    console.log(`[reservoir] updated from ${colo}`);
  } catch (error) {
    console.warn(`[reservoir] from ${colo}: ${error.message}`);
  }
  await env.DATA.put(RESERVOIR, value, { metadata: { checkedAt, triedAt: Date.now() } });
}

const olderThan = (at, ms) => !(Date.now() - at < ms);

export default {
  async scheduled(controller, env) {
    if (controller.cron !== QUAKE_CRON) {
      await refresh(env);
      return;
    }
    const minute = new Date(controller.scheduledTime).getUTCMinutes();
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
    if (file === CAMERA) {
      const { value, metadata } = await env.DATA.getWithMetadata(CAMERA, "arrayBuffer");
      if (!value) return new Response("Not found", { status: 404 });
      return new Response(value, {
        headers: { "Content-Type": metadata?.type ?? "image/jpeg", "Cache-Control": "no-store" },
      });
    }
    if (file !== "summary.json" && file !== "water-history.json" && file !== QUAKES && file !== QUAKE_BACKUPS && file !== POWER && file !== RESERVOIR) {
      // Notably radar.png: the committed copy is old and must not pass for current.
      return new Response("Not found", { status: 404 });
    }
    const { value, metadata } = await env.DATA.getWithMetadata(file);
    if (file === "summary.json" && !(Date.now() - metadata?.at < OVERDUE_MS)) {
      ctx.waitUntil(refresh(env));
    }
    if (file === RESERVOIR && olderThan(metadata?.checkedAt, RESERVOIR_REFRESH_MS) && olderThan(metadata?.triedAt, RESERVOIR_RETRY_MS)) {
      ctx.waitUntil(refreshReservoir(env, value, metadata, request.cf?.colo));
    }
    if (value == null && (file === QUAKES || file === QUAKE_BACKUPS || file === POWER || file === RESERVOIR))
      return new Response("Not found", { status: 404 });
    if (value == null) return env.ASSETS.fetch(request);
    return new Response(value, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  },
};
