// Cloudflare Worker: serves docs/ as the site and keeps the data fresh.
// A Cron Trigger collects every source hourly into KV; /data/*.json is answered
// from there. See wrangler.jsonc and the README for deployment.
import { collect } from "../scripts/collect.mjs";

// Data older than this means a cron run was missed (or none has happened yet).
const OVERDUE_MS = 90 * 60_000;

async function refresh(env) {
  const [previous, history] = await Promise.all([
    env.DATA.get("summary.json", "json"),
    env.DATA.get("water-history.json", "json"),
  ]);
  // The very first run starts from the history committed with the site.
  const seed = history ?? (await (await env.ASSETS.fetch("https://assets.local/data/water-history.json")).json());
  const next = await collect(previous ?? {}, seed);
  await Promise.all([
    env.DATA.put("summary.json", JSON.stringify(next.summary), { metadata: { at: Date.now() } }),
    env.DATA.put("water-history.json", JSON.stringify(next.history)),
  ]);
}

export default {
  async scheduled(_controller, env) {
    await refresh(env);
  },

  // Only /data/* reaches the Worker (run_worker_first); the rest is static.
  async fetch(request, env, ctx) {
    const file = new URL(request.url).pathname.slice("/data/".length);
    if (file !== "summary.json" && file !== "water-history.json") {
      // Notably radar.png: the committed copy is old and must not pass for current.
      return new Response("Not found", { status: 404 });
    }
    const { value, metadata } = await env.DATA.getWithMetadata(file);
    if (file === "summary.json" && !(Date.now() - metadata?.at < OVERDUE_MS)) {
      ctx.waitUntil(refresh(env));
    }
    if (value == null) return env.ASSETS.fetch(request);
    return new Response(value, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  },
};
