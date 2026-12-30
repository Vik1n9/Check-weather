// Gathers every source into the summary the page reads. No file or platform access
// here: the Cloudflare Worker (worker/index.js) stores the result in KV, and
// scripts/prefetch.mjs writes it to docs/data/ for GitHub Pages.
//
// Each source is isolated: a failure in one degrades gracefully and never
// blanks out the previously-good summary.
import {
  getWeather,
  getRiverStation,
  getWaterStationPOI,
  getWaterStationChart,
  getWaterStationOpenData,
  getTodayRainProbability,
  getWarnings,
  getPower,
  getReservoir,
  appendWaterHistory,
  computeTodayHighLow,
  parseTaipeiTime,
  taipeiClock,
  RIVER_URL,
  TARGET_STATION,
} from "./sources.mjs";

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
    // null when the forecast module was down; collect() then keeps the last one.
    rainSlots: rainSlots.length ? rainSlots : null,
    source: weather.source,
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

// ---- All sources ----------------------------------------------------------
const RESERVOIR_REFRESH_MS = (5 * 60 + 45) * 60_000; // 5 h 45 min; at most once in 6 hours

// `previous` and `history` are the last stored results (or {} and []).
export async function collect(previous = {}, history = []) {
  const previousReservoir = previous.reservoir ?? null;
  const reservoirCheckedAt = Date.parse(previousReservoir?.checkedAt ?? "");
  const reservoirFresh = Number.isFinite(reservoirCheckedAt)
    && Date.now() - reservoirCheckedAt < RESERVOIR_REFRESH_MS;
  const reservoirTask = reservoirFresh
    ? Promise.resolve(previousReservoir)
    : getReservoir().then((reservoir) => ({
      ...reservoir,
      checkedAt: new Date(Date.now()).toISOString(),
    }));

  const [weatherR, waterR, warningsR, powerR, reservoirR] = await Promise.allSettled([
    prefetchWeather(),
    prefetchWater(),
    getWarnings(),
    getPower(),
    reservoirTask,
  ]);
  for (const [name, r] of Object.entries({
    weather: weatherR,
    water: waterR,
    warnings: warningsR,
    power: powerR,
    reservoir: reservoirR,
  }))
    if (r.status === "rejected") console.error(`[${name}] ${r.reason?.message}`);

  const weather = weatherR.status === "fulfilled" ? weatherR.value : previous.weather ?? null;
  // Slots are absolute times, so an older forecast stays usable until it runs out.
  if (weather && !weather.rainSlots) weather.rainSlots = previous.weather?.rainSlots ?? null;

  const summary = {
    weather,
    // On a transient water failure keep the last-good reading so the card
    // doesn't blank out (the site is occasionally unreachable from abroad).
    water: waterR.status === "fulfilled"
      ? waterR.value
      : previous.water ?? { found: false, station: TARGET_STATION, liveUrl: RIVER_URL, note: "暫時無法取得水位資料。" },
    // Kept with its own checkedAt, so the page can tell "no warnings" from "stale".
    warnings: warningsR.status === "fulfilled" ? warningsR.value : previous.warnings ?? null,
    power: powerR.status === "fulfilled" ? powerR.value : previous.power ?? null,
    reservoir: reservoirR.status === "fulfilled" ? reservoirR.value : previous.reservoir ?? null,
    generatedAt: new Date().toISOString(),
    generatedAtTaipei: taipeiClock(),
  };
  console.log(
    `weather: ${weatherR.status}, warnings: ${warningsR.status}, water: ${summary.water?.found ? "found" : "missing"}, ` +
    `power: ${powerR.status}, reservoir: ${reservoirR.status}`,
  );
  return {
    summary,
    history: appendWaterHistory(
      history,
      summary.water?.found ? summary.water.observedAt : "",
      parseFloat(summary.water?.level),
    ),
  };
}
