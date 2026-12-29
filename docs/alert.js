// Decides the dashboard's alert level. Pure functions, shared with the tests.
//
//   severe   豪雨以上／大雷雨／陸上強風／颱風警報 in force for the area,
//            or an earthquake of 震度 2 or more in 中壢 or 3 or more in 桃園市 (for 2 hours or until closed)
//   red      大雨特報 in force for the area,
//            or rain probability at or above the threshold within the next 3 hours,
//            or 新街溪 at or above its 紅色警戒 level
//   yellow   … within the next 5 hours, or at or above 黃色警戒
//   unknown  no forecast covering the next 5 hours, so "no alert" cannot be claimed
//   normal
export const RAIN_THRESHOLD = 70; // percent; alerts at this value and above, see the README
export const RED_HOURS = 3;
export const YELLOW_HOURS = 5;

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

const WATER_STALE_MS = 3 * HOUR;

// The stream against its official 警戒 levels: red, yellow, normal or unknown.
// An old high reading keeps alerting (a gauge can fail in the flood it measures),
// but an old low one is no proof that all is well.
export function evaluateWater(water, now = Date.now()) {
  const level = water?.found ? parseFloat(water.level) : NaN;
  const { yellowAlertM: yellow, redAlertM: red } = water?.chart || {};
  const known = Number.isFinite(level) && Number.isFinite(yellow) && Number.isFinite(red);
  const state =
    !known ? "unknown"
    : level >= red ? "red"
    : level >= yellow ? "yellow"
    : now - Date.parse(water.observedAtIso) > WATER_STALE_MS ? "unknown"
    : "normal";
  return { state, level, yellow, red };
}

// Quakes still to be shown: within their display time and not closed by hand.
export function activeQuakes(quakes, closed = [], now = Date.now()) {
  return (quakes?.items || []).filter((q) => Date.parse(q.until) > now && !closed.includes(q.id));
}

// 大雨特報, one step below the severe 豪雨 levels of the same warning (W26).
export const isHeavyRain = (w) => !w.severe && /^W26\b/.test(w.code);

const quakeWarning = (q) => ({
  name: `地震報告（${q.scope} ${q.level}）`,
  area: [`規模 ${q.magnitude}`, q.location].filter(Boolean).join("，"),
  severe: true,
});

// `quakes` are the active ones, newest first; only the newest is named.
export function evaluateAlert(data, now = Date.now(), quakes = []) {
  const slots = data?.weather?.rainSlots;
  const red = maxRainWithin(slots, RED_HOURS, now);
  const yellow = maxRainWithin(slots, YELLOW_HOURS, now);
  const warnings = [
    ...quakes.slice(0, 1).map(quakeWarning),
    ...(data?.warnings?.items || []).filter((w) => !w.validTo || Date.parse(w.validTo) > now),
  ];

  const rainLevel =
    red.max >= RAIN_THRESHOLD ? "red"
    : yellow.max >= RAIN_THRESHOLD ? "yellow"
    : yellow.complete ? "normal"
    : "unknown";

  const water = evaluateWater(data?.water, now);
  const either = (level) => rainLevel === level || water.state === level;

  return {
    level:
      warnings.some((w) => w.severe) ? "severe"
      : warnings.some(isHeavyRain) || either("red") ? "red"
      : either("yellow") ? "yellow"
      : rainLevel,
    rainLevel,
    water,
    warnings,
    rain3h: red.max,
    rain5h: yellow.max,
  };
}
