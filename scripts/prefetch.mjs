// Prefetch script — runs in GitHub Actions (or locally with `npm run prefetch`).
// Writes static artifacts into docs/data/ for GitHub Pages and local previews.
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { collect } from "./collect.mjs";
import { getRadar, getReservoir } from "./sources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "..", "docs", "data");

const RADAR_PNG = path.join(dataDir, "radar.png");
const SUMMARY_JSON = path.join(dataDir, "summary.json");
const HISTORY_JSON = path.join(dataDir, "water-history.json");

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf-8"));
  } catch {
    return fallback;
  }
}

// ---- Radar ----------------------------------------------------------------
async function prefetchRadar() {
  const radar = await getRadar();
  let imageSaved = false;
  try {
    const response = await fetch(radar.imageUrl, {
      headers: { "User-Agent": "Mozilla/5.0 watcher", Referer: "https://www.cwa.gov.tw/" },
    });
    if (!response.ok) throw new Error(`radar image ${response.status}`);
    const buf = Buffer.from(await response.arrayBuffer());
    await writeFile(RADAR_PNG, buf);
    imageSaved = true;
  } catch (error) {
    console.warn(`[radar] image download failed, will hotlink: ${error.message}`);
  }
  return {
    observedAt: radar.observedAt,
    caption: `${radar.mode}，${radar.area}，靜止圖`,
    imageFile: imageSaved ? "radar.png" : null,
    imageUrl: imageSaved ? null : radar.imageUrl,
    source: radar.source,
  };
}

// ---- Main -----------------------------------------------------------------
async function main() {
  await mkdir(dataDir, { recursive: true });
  const previous = await readJson(SUMMARY_JSON, {});
  const [{ summary, history }, radar, reservoir] = await Promise.all([
    collect(previous, await readJson(HISTORY_JSON, [])),
    prefetchRadar().catch((error) => {
      console.error(`[radar] ${error.message}`);
      return previous.radar ?? null;
    }),
    getReservoir().catch((error) => {
      console.error(`[reservoir] ${error.message}`);
      return previous.reservoir ?? null;
    }),
  ]);
  await writeFile(SUMMARY_JSON, JSON.stringify({ ...summary, radar, reservoir }, null, 2));
  await writeFile(HISTORY_JSON, JSON.stringify(history));
  console.log(`Wrote ${SUMMARY_JSON} (water history: ${history.length})`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
