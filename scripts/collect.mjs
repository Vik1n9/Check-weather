// Gathers every source into the summary the page reads. No file or platform access
// here: the Cloudflare Worker (worker/index.js) stores the result in KV, and
// scripts/prefetch.mjs writes it to docs/data/ for GitHub Pages.
//
// Each source is isolated: a failure in one degrades gracefully and never
// blanks out the previously-good summary.
import {
  getWeatherOrBackup,
  getRiverStation,
  getWaterStationPOI,
  getWaterStationChart,
  getWaterStationOpenData,
  getTodayRainProbability,
  getWarnings,
  getBackupWarnings,
  getPower,
  appendWaterHistory,
  computeTodayHighLow,
  parseTaipeiTime,
  taipeiClock,
  RIVER_URL,
  TARGET_STATION,
} from "./sources.mjs";

// ---- Weather --------------------------------------------------------------
async function prefetchWeather() {
  const { weather, place } = await getWeatherOrBackup();
  const today = computeTodayHighLow(weather);
  let rainSlots = [];
  // Today's rain probability is a separate module; never let it sink the whole
  // weather card if it's momentarily unavailable.
  try {
    const pop = await getTodayRainProbability(place);
    today.rainProbabilityPercent = pop.probabilityPercent;
    rainSlots = pop.slots;
  } catch (error) {
    console.warn(`[weather] rain probability unavailable: ${error.message}`);
    today.rainProbabilityPercent = null;
  }
  return {
    station: weather.station,
    ...(weather.backup ? { backup: true } : {}), // another place: the page says so
    observedAt: weather.observedAt,
    observedAtIso: weather.observedAtIso, // the page tells by it when the station has stopped
    current: weather.current,
    today,
    // null when the forecast module was down; collect() then keeps the last one.
    rainSlots: rainSlots.length ? rainSlots : null,
    forecastAt: new Date().toISOString(), // when rainSlots was read
    source: weather.source,
  };
}

// ---- Water (新街橋 river-stage station, plain HTTP) ------------------------
// 桃園開放資料 carries the level, time, warning levels and the live station image in
// one 56 KB file. winfo.tycg.gov.tw has the same station in three more requests; it
// is asked only when open data has no level, because it refuses most connections from
// Cloudflare and GitHub, and its 317 KB map page costs much of the Worker's CPU time.
async function prefetchWater() {
  const [openR] = await Promise.allSettled([getWaterStationOpenData()]);
  if (openR.status === "rejected") console.warn(`[water] open data: ${openR.reason?.message}`);
  const open = openR.status === "fulfilled" ? openR.value : { found: false };
  const skipped = { status: "fulfilled", value: { found: false } };
  const [riverR, poiR, chartR] = open.found ? [skipped, skipped, skipped] : await Promise.allSettled([
    getRiverStation(TARGET_STATION),
    getWaterStationPOI(TARGET_STATION),
    getWaterStationChart(),
  ]);
  const river = riverR.status === "fulfilled" ? riverR.value : { found: false };
  const poi = poiR.status === "fulfilled" ? poiR.value : { found: false };
  if (riverR.status === "rejected") console.warn(`[water] map page: ${riverR.reason?.message}`);
  if (poiR.status === "rejected") console.warn(`[water] POI feed: ${poiR.reason?.message}`);
  if (chartR.status === "rejected") console.warn(`[water] cross-section: ${chartR.reason?.message}`);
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

// ---- All sources ----------------------------------------------------------
const SOURCES = { weather: prefetchWeather, water: prefetchWater, warnings: getWarnings, power: getPower };

// `previous` and `history` are the last stored results (or {} and []). `parts` names
// the sources to ask; the others keep their previous value, as a failed one does.
export async function collect(previous = {}, history = [], parts = Object.keys(SOURCES)) {
  const settled = await Promise.allSettled(parts.map((name) => SOURCES[name]()));
  const results = Object.fromEntries(parts.map((name, i) => [name, settled[i]]));
  for (const [name, r] of Object.entries(results))
    if (r.status === "rejected") console.error(`[${name}] ${r.reason?.message}`);
  const kept = { status: "kept" };
  const { weather: weatherR = kept, water: waterR = kept, warnings: warningsR = kept, power: powerR = kept } = results;

  // The warning backup is only asked when the main source failed. Keep the
  // previous warnings if it fails too.
  let warningsResult = warningsR;
  if (warningsR.status === "rejected") {
    try {
      const backup = await getBackupWarnings(previous.warnings);
      warningsResult = { status: "fulfilled", value: backup };
      console.log(`[warnings] backup used: ${backup.items.length} items`);
    } catch (error) {
      console.warn(`[warnings] backup failed: ${error.message}`);
    }
  }

  const weather = weatherR.status === "fulfilled" ? weatherR.value : previous.weather ?? null;
  // Slots are absolute times, so the last forecast is kept, with its own time: the
  // page does not call it "no rain" once it is too old.
  if (weatherR.status === "fulfilled" && !weather.rainSlots) {
    weather.rainSlots = previous.weather?.rainSlots ?? null;
    weather.forecastAt = previous.weather?.forecastAt ?? null;
  }

  const summary = {
    weather,
    // On a transient water failure keep the last-good reading so the card
    // doesn't blank out (the site is occasionally unreachable from abroad).
    water: waterR.status === "fulfilled"
      ? waterR.value
      : previous.water ?? { found: false, station: TARGET_STATION, liveUrl: RIVER_URL, note: "暫時無法取得水位資料。" },
    // Kept with its own checkedAt, so the page can tell "no warnings" from "stale".
    warnings: warningsResult.status === "fulfilled" ? warningsResult.value : previous.warnings ?? null,
    power: powerR.status === "fulfilled" ? powerR.value : previous.power ?? null,
    generatedAt: new Date().toISOString(),
    generatedAtTaipei: taipeiClock(),
  };
  console.log(parts.map((name) =>
    `${name}: ${name === "water" ? (summary.water?.found ? "found" : "missing") : results[name].status}`).join(", "));
  return {
    summary,
    history: appendWaterHistory(
      history,
      summary.water?.found ? summary.water.observedAt : "",
      parseFloat(summary.water?.level),
    ),
  };
}
