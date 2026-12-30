// Decides the dashboard's alert level. Pure functions, shared with the tests.
//
//   severe   豪雨以上／大雷雨／陸上強風／颱風警報 in force for the area,
//            or an earthquake of 震度 2 or more in 中壢 or 3 or more in 桃園市 (for 2 hours or until closed)
//   red      大雨特報 in force for the area,
//            or rain probability at or above the threshold within the next 3 hours,
//            or 新街溪 at or above its 紅色警戒 level
//   yellow   … within the next 5 hours, or at or above 黃色警戒
//   unknown  no forecast covering the next 5 hours, or one that was read more than
//            3 hours ago, so "no alert" cannot be claimed
//   normal
export const RAIN_THRESHOLD = 70; // percent; alerts at this value and above, see the README
export const RED_HOURS = 3;
export const YELLOW_HOURS = 5;
export const FORECAST_LATE_MS = 3 * 3600_000; // read hourly; past the red-alert horizon

export const WATER_NAMES = { red: "紅色警戒", yellow: "黃色警戒" };
export const POWER_NAMES = {
  yellow: "供電吃緊（黃燈）",
  orange: "供電警戒（橘燈）",
  red: "限電警戒（紅燈）",
  black: "限電準備（黑燈）",
};

const HOUR = 3600_000;

// Highest probability among the slots overlapping [now, now + hours), or null
// when the slots do not cover that whole window.
export function maxRainWithin(slots, hours, now) {
  const until = now + hours * HOUR;
  const hits = (slots || []).filter((s) => Date.parse(s.start) < until && Date.parse(s.end) > now);
  let covered = now;
  for (const s of hits) if (Date.parse(s.start) <= covered) covered = Math.max(covered, Date.parse(s.end));
  return { max: hits.length ? Math.max(...hits.map((s) => s.pop)) : null, complete: covered >= until };
}

const POWER_STALE_MS = 3 * HOUR;

const finite = (value) => {
  if (value == null || value === "" || value === "-") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

// 台電供電燈號: 綠 (normal) at 10% and above, 黃 6–10%, 橘 6% and below,
// 紅 at reserve capacity 90 萬瓩 and below, 黑 at 50 萬瓩 and below.
// The most serious rule wins; the official indicator letter is not used.
export function evaluatePower(power, now = Date.now()) {
  const reserve = finite(power?.reserve);
  const reservePercent = finite(power?.reservePercent);
  const publishedAt = Date.parse(power?.publishedAt);
  const unknown = { state: "unknown", reserve, reservePercent };
  if (!power || (reserve == null && reservePercent == null)) return unknown;
  if (!Number.isFinite(publishedAt) || now - publishedAt > POWER_STALE_MS) return unknown;

  const state =
    reserve != null && reserve <= 50 ? "black"
    : reserve != null && reserve <= 90 ? "red"
    : reservePercent != null && reservePercent <= 6 ? "orange"
    : reservePercent != null && reservePercent < 10 ? "yellow"
    : "normal";
  return { state, reserve, reservePercent };
}

// The stream against its official 警戒 levels: red, yellow, normal or unknown.
// The latest reading decides, however old it is; the card shows its age in red.
export function evaluateWater(water) {
  const level = water?.found ? parseFloat(water.level) : NaN;
  const { yellowAlertM: yellow, redAlertM: red } = water?.chart || {};
  const known = Number.isFinite(level) && Number.isFinite(yellow) && Number.isFinite(red);
  const state =
    !known ? "unknown"
    : level >= red ? "red"
    : level >= yellow ? "yellow"
    : "normal";
  return { state, level, yellow, red };
}

// 震度 levels from 1 to 7; "5弱" < "5強". Missing intensity ranks below 1級.
export function intensityRank(level) {
  if (!level) return -1;
  const value = parseInt(String(level), 10);
  if (!Number.isFinite(value)) return -1;
  return value + (String(level).includes("強") ? 0.5 : 0);
}

// Quakes still to be shown: within their display time and not closed by hand.
// Strongest first, so an aftershock never hides the main shock.
export function activeQuakes(quakes, closed = [], now = Date.now()) {
  const top = (q) => Math.max(intensityRank(q.intensity), intensityRank(q.countyIntensity));
  const newest = (q) => Date.parse(q.originAt ?? q.id) || 0;
  return (quakes?.items || [])
    .filter((q) => Date.parse(q.until) > now && !closed.includes(q.id))
    .sort((a, b) => top(b) - top(a) || intensityRank(b.intensity) - intensityRank(a.intensity) || newest(b) - newest(a));
}

// Text under the pop-up when there is more than one active quake.
export function quakeMoreText(quakes) {
  if (!quakes || quakes.length <= 1) return "";
  const [shown] = quakes;
  const newest = quakes.reduce((latest, q) => (Date.parse(q.originAt) > Date.parse(latest.originAt) ? q : latest));
  if (Date.parse(shown.originAt) >= Date.parse(newest.originAt))
    return `2 小時內另有 ${quakes.length - 1} 起達警報標準的地震`;
  const hhmm = new Date(Date.parse(newest.originAt) + 8 * HOUR).toISOString().slice(11, 16);
  const count = quakes.length >= 3 ? `，2 小時內共 ${quakes.length} 起` : "";
  return `最新一起：${hhmm} ${newest.scope} ${newest.level}（規模 ${newest.magnitude ?? "--"}）${count}`;
}

// 大雨特報, one step below the severe 豪雨 levels of the same warning (W26).
export const isHeavyRain = (w) => !w.severe && /^W26\b/.test(w.code);

const quakeWarning = (q) => ({
  name: `地震報告（${q.scope} ${q.level}）`,
  area: [`規模 ${q.magnitude}`, q.location].filter(Boolean).join("，"),
  severe: true,
});

// `quakes` are the active ones, strongest first; only the first is named.
export function evaluateAlert(data, now = Date.now(), quakes = []) {
  const slots = data?.weather?.rainSlots;
  const red = maxRainWithin(slots, RED_HOURS, now);
  const yellow = maxRainWithin(slots, YELLOW_HOURS, now);
  const warnings = [
    ...quakes.slice(0, 1).map(quakeWarning),
    ...(data?.warnings?.items || []).filter((w) => !w.validTo || Date.parse(w.validTo) > now),
  ];

  // An old forecast can still warn, but it cannot say that there is nothing to warn of.
  const forecastLate = now - Date.parse(data?.weather?.forecastAt) > FORECAST_LATE_MS;
  const rainLevel =
    red.max >= RAIN_THRESHOLD ? "red"
    : yellow.max >= RAIN_THRESHOLD ? "yellow"
    : yellow.complete && !forecastLate ? "normal"
    : "unknown";

  const water = evaluateWater(data?.water);
  const power = evaluatePower(data?.power, now);
  const powerLevel =
    power.state === "red" || power.state === "black" ? "red"
    : power.state === "yellow" || power.state === "orange" ? "yellow"
    : null;
  const either = (level) => rainLevel === level || water.state === level || powerLevel === level;

  return {
    level:
      warnings.some((w) => w.severe) ? "severe"
      : warnings.some(isHeavyRain) || either("red") ? "red"
      : either("yellow") ? "yellow"
      : rainLevel,
    rainLevel,
    forecastLate,
    water,
    power,
    warnings,
    rain3h: red.max,
    rain5h: yellow.max,
  };
}
