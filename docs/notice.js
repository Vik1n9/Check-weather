// Report tape: pure time, alarm-tracking and wording rules, shared with the tests.
import { isHeavyRain, POWER_NAMES, WATER_NAMES } from "./alert.js";

export const NOTICE_HOURS = [9, 12, 15, 17];
export const NOTICE_MS = 5 * 60_000;
export const ALARM_NOTICE_MS = 10 * 60_000;
export const ALARM_FORGET_MS = 60 * 60_000;

const POWER_RANKS = { yellow: 1, orange: 2, red: 3, black: 4 };
const LEVEL_RANKS = { yellow: 1, red: 2 };

const TAIPEI_OFFSET_MS = 8 * 3600_000;

// Fixed UTC+8 arithmetic keeps the schedule independent of the viewer's zone.
export function noticeSlot(now) {
  const ms = Number(now);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + TAIPEI_OFFSET_MS);
  const hour = shifted.getUTCHours();
  if (!NOTICE_HOURS.includes(hour)) return null;
  const elapsed = ((shifted.getUTCMinutes() * 60 + shifted.getUTCSeconds()) * 1000) + shifted.getUTCMilliseconds();
  if (elapsed >= NOTICE_MS) return null;
  const date = [
    String(shifted.getUTCFullYear()).padStart(4, "0"),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(shifted.getUTCDate()).padStart(2, "0"),
  ].join("-");
  return {
    id: `${date}T${String(hour).padStart(2, "0")}`,
    until: ms - elapsed + NOTICE_MS,
  };
}

// One entry per alarm kind: repeated warnings of the same kind keep the worst rank.
export function currentAlarms(alert) {
  const ranks = new Map();
  const raise = (key, rank) => {
    if (!ranks.has(key) || rank > ranks.get(key)) ranks.set(key, rank);
  };

  for (const w of alert?.warnings || []) {
    if (!w.code || !(w.severe || isHeavyRain(w))) continue;
    const numbered = w.code.match(/^W(25|26)-(\d+)$/);
    if (numbered) {
      raise(`W${numbered[1]}`, Number(numbered[2]));
    } else if (w.code === "TY_WARN") {
      raise("TY_WARN", String(w.name || "").includes("陸上") ? 2 : 1);
    } else {
      raise(w.code, 1);
    }
  }

  if (LEVEL_RANKS[alert?.water?.state]) raise("water", LEVEL_RANKS[alert.water.state]);
  if (LEVEL_RANKS[alert?.rainLevel]) raise("rain", LEVEL_RANKS[alert.rainLevel]);
  if (POWER_RANKS[alert?.power?.state]) raise("power", POWER_RANKS[alert.power.state]);

  return [...ranks].map(([key, rank]) => ({ key, rank }));
}

// A closed page or a long outage must not turn an ongoing alarm into a new one,
// unless it was away for more than an hour.
export function trackAlarms(seen, alarms, now) {
  const next = {};
  for (const [key, entry] of Object.entries(seen || {})) next[key] = { ...entry };

  const present = new Set(alarms.map((a) => a.key));
  for (const key of Object.keys(next)) {
    if (!present.has(key) && now - next[key].at > ALARM_FORGET_MS) delete next[key];
  }

  let triggered = false;
  for (const { key, rank } of alarms) {
    const entry = next[key];
    if (!entry) {
      next[key] = { rank, at: now };
      triggered = true;
      continue;
    }
    const expired = now - entry.at > ALARM_FORGET_MS;
    if (expired) {
      if (rank >= entry.rank) triggered = true;
      next[key] = { rank, at: now };
    } else if (rank > entry.rank) {
      next[key] = { rank, at: now };
      triggered = true;
    } else if (rank === entry.rank) {
      next[key] = { rank, at: now };
    }
  }

  return { seen: next, triggered };
}

export function noticeContent(alert, { hasWarnings, stale, quakeLate }) {
  const warnings = alert?.warnings || [];
  const severe = warnings.filter((w) => w.severe);
  // Only what the dashboard itself counts as an alert: 濃霧特報 and the like do not
  // change its background, so the tape must not call them alarms either.
  const warningNames = [...severe, ...warnings.filter(isHeavyRain)].map((w) => w.name);

  const waterState = alert?.water?.state;
  const waterAlarm =
    waterState === "yellow" || waterState === "red"
      ? `溪水位 ${alert.water.level.toFixed(2)} m ${WATER_NAMES[waterState]}`
      : null;
  const rainAlarm =
    alert?.rainLevel === "red" ? "即將降雨"
    : alert?.rainLevel === "yellow" ? "降雨注意"
    : null;
  const powerAlarm = POWER_NAMES[alert?.power?.state] || null;
  const extra = [waterAlarm, rainAlarm, powerAlarm].filter(Boolean);
  const total = warningNames.length + extra.length;

  // With several alarms the parenthetical details no longer fit on the tape.
  const alarms = [
    ...warningNames.map((name) => (total >= 2 ? name.replace(/（.*?）/g, "") : name)),
    ...extra,
  ];
  if (alarms.length)
    return { tone: "alarm", label: `${alarms.length} 項警報`, items: alarms };

  const reasons = [];
  if (stale) {
    reasons.push("資料過舊");
  } else {
    const missing = [];
    if (!hasWarnings) missing.push("特報");
    if (alert?.rainLevel === "unknown") missing.push("降雨預報");
    if (alert?.water?.state === "unknown") missing.push("水位");
    if (alert?.power?.state === "unknown") missing.push("電力");
    if (missing.length) reasons.push(`${missing.join("、")}資料不足`);
  }
  if (quakeLate) reasons.push("地震偵測中斷");
  if (reasons.length)
    return {
      tone: "unknown",
      label: "資料不足",
      items: [`${reasons.join("，")}，無法確認是否正常`],
    };

  return { tone: "normal", label: "", items: ["目前各項數據正常"] };
}
