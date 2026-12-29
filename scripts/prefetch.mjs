// Prefetch script — runs in GitHub Actions (or locally with `npm run prefetch`).
// Fetches the data sources and writes static artifacts into docs/data/ for
// GitHub Pages. server.js calls the same refresh() for its own live data folder.
//
// Water: the 新街橋 river-stage station is read straight off the Taoyuan map
// home page (Default.aspx) via a plain HTTP GET — no headless browser. The
// official cross-section popup cannot be embedded on github.io (the source
// sends X-Frame-Options: SAMEORIGIN), so the page links out to it live.
//
// Each source is isolated: a failure in one degrades gracefully and never
// blanks out the previously-good summary.
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getWeather,
  getRadar,
  getRiverStation,
  getWaterStationPOI,
  getWaterStationChart,
  getWaterStationOpenData,
  getTodayRainProbability,
  getWarnings,
  appendWaterHistory,
  computeTodayHighLow,
  parseTaipeiTime,
  RIVER_URL,
  TARGET_STATION,
} from "./sources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DOCS_DATA_DIR = path.join(__dirname, "..", "docs", "data");

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf-8"));
  } catch {
    return fallback;
  }
}

function taipeiNow(now = new Date()) {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
}

// ---- Weather --------------------------------------------------------------
async function prefetchWeather() {
  const weather = await getWeather();
  const today = computeTodayHighLow(weather);
  let rainSlots = [];
  // Today's rain probability is a separate module; never let it sink the whole
  // weather card if it's momentarily unavailable.
  try {
    const pop = await getTodayRainProbability();
    today.rainProbabilityPercent = pop.probabilityPercent;
    rainSlots = pop.slots;
  } catch (error) {
    console.warn(`[weather] rain probability unavailable: ${error.message}`);
    today.rainProbabilityPercent = null;
  }
  return {
    station: weather.station,
    observedAt: weather.observedAt,
    current: weather.current,
    today,
    // null when the forecast module was down; main() then keeps the last one.
    rainSlots: rainSlots.length ? rainSlots : null,
    source: weather.source,
  };
}

// ---- Radar ----------------------------------------------------------------
async function prefetchRadar(dataDir) {
  const radar = await getRadar();
  let imageSaved = false;
  try {
    const response = await fetch(radar.imageUrl, {
      headers: { "User-Agent": "Mozilla/5.0 watcher", Referer: "https://www.cwa.gov.tw/" },
    });
    if (!response.ok) throw new Error(`radar image ${response.status}`);
    const buf = Buffer.from(await response.arrayBuffer());
    await writeFile(path.join(dataDir, "radar.png"), buf);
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

// ---- Water (新街橋 river-stage station, plain HTTP) ------------------------
// Two complementary官方 sources: the Default.aspx repeater (溪流 + level) and the
// map POI feed (bank height, observed time, and the live station image the map
// popup shows). The image is a plain <img>, so — unlike the X-Frame-Options
// guarded map page — it can be embedded / opened directly.
// Both live on winfo.tycg.gov.tw; 桃園開放資料 is a separate host carrying the
// same station and fills in whatever winfo did not deliver.
async function prefetchWater() {
  const [riverR, poiR, chartR, openR] = await Promise.allSettled([
    getRiverStation(TARGET_STATION),
    getWaterStationPOI(TARGET_STATION),
    getWaterStationChart(),
    getWaterStationOpenData(),
  ]);
  const river = riverR.status === "fulfilled" ? riverR.value : { found: false };
  const poi = poiR.status === "fulfilled" ? poiR.value : { found: false };
  const open = openR.status === "fulfilled" ? openR.value : { found: false };
  if (riverR.status === "rejected") console.warn(`[water] map page: ${riverR.reason?.message}`);
  if (poiR.status === "rejected") console.warn(`[water] POI feed: ${poiR.reason?.message}`);
  if (chartR.status === "rejected") console.warn(`[water] cross-section: ${chartR.reason?.message}`);
  if (openR.status === "rejected") console.warn(`[water] open data: ${openR.reason?.message}`);
  // The cross-section detail (水位圖) — banks, 黃/紅警戒, 海拔高, current level.
  // Optional: if it's momentarily down the rest of the water card still renders.
  const chart = chartR.status === "fulfilled" && chartR.value.found ? chartR.value : open.chart ?? null;

  if (!river.found && !poi.found && !open.found && !chart) {
    return {
      found: false,
      station: TARGET_STATION,
      source: river.source || poi.source || open.source,
      liveUrl: RIVER_URL,
      note: `來源頁暫無「${TARGET_STATION}」水位資料。`,
    };
  }
  return {
    found: true,
    station: poi.station || river.station || open.station || chart?.station || TARGET_STATION,
    stream: river.stream || open.stream || "",
    level: poi.level || river.waterLevel || open.level || (chart ? `${chart.currentLevelM}m` : ""),
    bankHeight: poi.bankHeight || open.bankHeight || (chart?.rightBankM != null ? `${chart.rightBankM}m` : ""),
    observedAt: poi.observedAt || open.observedAt || "",
    // winfo and open data print the time differently; the page uses this one.
    observedAtIso: parseTaipeiTime(poi.observedAt || open.observedAt),
    lat: poi.lat || river.lat || open.lat || "",
    lon: poi.lon || river.lon || open.lon || "",
    // Live station image — embedded / opened directly (a plain <img>, so the
    // map page's X-Frame-Options does not apply). null when the feed had none.
    imageUrl: poi.imageUrl || open.imageUrl || null,
    // Official cross-section (水位圖) detail used to draw the 剖面圖 above the
    // live image; null when the detail page was unavailable.
    chart,
    // Official map (fallback link, e.g. when the live image is offline).
    liveUrl: RIVER_URL,
    source: [poi, river, open, chart].find((s) => s?.found)?.source,
  };
}

// ---- Main -----------------------------------------------------------------
export async function refresh(dataDir = DOCS_DATA_DIR) {
  await mkdir(dataDir, { recursive: true });
  const summaryFile = path.join(dataDir, "summary.json");
  const historyFile = path.join(dataDir, "water-history.json");

  // Keep last-good summary so partial failures don't blank out the UI.
  const previous = await readJson(summaryFile, {});

  const [weatherR, radarR, waterR, warningsR] = await Promise.allSettled([
    prefetchWeather(),
    prefetchRadar(dataDir),
    prefetchWater(),
    getWarnings(),
  ]);

  const weather = weatherR.status === "fulfilled" ? weatherR.value : previous.weather ?? null;
  // Slots are absolute times, so an older forecast stays usable until it runs out.
  if (weather && !weather.rainSlots) weather.rainSlots = previous.weather?.rainSlots ?? null;

  const summary = {
    weather,
    radar: radarR.status === "fulfilled" ? radarR.value : previous.radar ?? null,
    // On a transient water failure keep the last-good reading so the card
    // doesn't blank out (the site is occasionally unreachable from runners).
    water: waterR.status === "fulfilled"
      ? waterR.value
      : previous.water ?? { found: false, station: TARGET_STATION, liveUrl: RIVER_URL, note: "暫時無法取得水位資料。" },
    // Kept with its own checkedAt, so the page can tell "no warnings" from "stale".
    warnings: warningsR.status === "fulfilled" ? warningsR.value : previous.warnings ?? null,
    generatedAt: new Date().toISOString(),
    generatedAtTaipei: taipeiNow(),
  };

  for (const [name, r] of Object.entries({ weather: weatherR, radar: radarR, water: waterR, warnings: warningsR }))
    if (r.status === "rejected") console.error(`[${name}] ${r.reason?.message}`);

  const history = appendWaterHistory(
    await readJson(historyFile, []),
    summary.water?.found ? summary.water.observedAt : "",
    parseFloat(summary.water?.level),
  );

  await writeFile(summaryFile, JSON.stringify(summary, null, 2));
  await writeFile(historyFile, JSON.stringify(history));
  console.log(`Wrote ${summaryFile}`);
  console.log(
    `  weather: ${weatherR.status}, radar: ${radarR.status}, warnings: ${warningsR.status}, ` +
    `water: ${summary.water?.found ? "found" : "missing"}, history: ${history.length}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  refresh().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
