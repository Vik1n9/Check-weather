// Decides the dashboard's alert level. Pure functions, shared with the tests.
//
//   severe   豪雨以上／大雷雨／陸上強風／颱風警報 in force for the area
//   red      rain probability above the threshold within the next 3 hours
//   yellow   … within the next 5 hours
//   unknown  no forecast covering the next 5 hours, so "no alert" cannot be claimed
//   normal
export const RAIN_THRESHOLD = 80; // percent; alerts when *above* this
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

export function evaluateAlert(data, now = Date.now()) {
  const slots = data?.weather?.rainSlots;
  const red = maxRainWithin(slots, RED_HOURS, now);
  const yellow = maxRainWithin(slots, YELLOW_HOURS, now);
  const warnings = (data?.warnings?.items || []).filter((w) => !w.validTo || Date.parse(w.validTo) > now);

  const rainLevel =
    red.max > RAIN_THRESHOLD ? "red"
    : yellow.max > RAIN_THRESHOLD ? "yellow"
    : yellow.complete ? "normal"
    : "unknown";

  return {
    level: warnings.some((w) => w.severe) ? "severe" : rainLevel,
    rainLevel,
    warnings,
    rain3h: red.max,
    rain5h: yellow.max,
  };
}
