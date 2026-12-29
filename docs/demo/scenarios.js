// Simulated data for the demo site. No DOM access, so Node.js can run it.
// The alert thresholds and quake trigger mirror docs/alert.js and scripts/sources.mjs.

import { intensityRank } from "../alert.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const QUAKE_IMAGE = "https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png";
const RIVER_URL = "https://winfo.tycg.gov.tw/tysafep/Default.aspx";

export const CATEGORIES = [
  {
    key: "rain",
    label: "降雨",
    options: [
      { value: "none", label: "無雨" },
      { value: "yellow", label: "5 小時內" },
      { value: "red", label: "3 小時內" },
      { value: "unknown", label: "預報不足" },
    ],
  },
  {
    key: "water",
    label: "水位",
    options: [
      { value: "normal", label: "正常" },
      { value: "yellow", label: "黃色警戒" },
      { value: "red", label: "紅色警戒" },
      { value: "stale", label: "讀值過舊" },
      { value: "missing", label: "無資料" },
    ],
  },
  {
    key: "quake",
    label: "地震",
    options: [
      { value: "none", label: "無" },
      { value: "town", label: "中壢 2 級" },
      { value: "county", label: "桃園 3 級" },
      { value: "strong", label: "中壢 5 弱" },
      { value: "multiple", label: "連續 2 起" },
      { value: "aftershock", label: "強震後餘震" },
    ],
  },
  {
    key: "warning",
    label: "特報",
    options: [
      { value: "none", label: "無" },
      { value: "heavy", label: "大雨" },
      { value: "torrential", label: "豪雨" },
      { value: "storm", label: "大雷雨" },
      { value: "wind", label: "陸上強風" },
      { value: "typhoon", label: "颱風" },
      { value: "multiple", label: "多項同時" },
    ],
  },
  {
    key: "system",
    label: "系統",
    options: [
      { value: "ok", label: "正常" },
      { value: "stale", label: "資料過舊" },
      { value: "quakeLate", label: "地震偵測中斷" },
    ],
  },
];

export function normalizeSelection(input) {
  const read = (key) => {
    if (!input) return undefined;
    if (typeof input.get === "function") return input.get(key);
    return input[key];
  };
  const selection = {};
  for (const { key, options } of CATEGORIES) {
    const value = read(key);
    selection[key] = options.some((option) => option.value === value) ? value : options[0].value;
  }
  return selection;
}

const toMs = (value) => (value instanceof Date ? value.getTime() : Number(value));
const taipeiStamp = (ms) => new Date(ms + 8 * HOUR).toISOString().slice(0, 19).replace("T", " ");

// Same result as quakeTrigger() in scripts/sources.mjs.
const QUAKE_MIN_INTENSITY = 2;
const QUAKE_MIN_COUNTY_INTENSITY = 3;

function quakeTrigger({ intensity, countyIntensity }) {
  if (intensity && intensityRank(intensity) >= QUAKE_MIN_INTENSITY)
    return { scope: "中壢震度", level: intensity };
  if (countyIntensity && intensityRank(countyIntensity) >= QUAKE_MIN_COUNTY_INTENSITY)
    return { scope: "桃園市最大震度", level: countyIntensity };
  return null;
}

function rainSlots(rain, nowMs) {
  const first = nowMs - HOUR;
  const count = rain === "unknown" ? 3 : 13;
  const slots = [];
  for (let i = 0; i < count; i++) {
    const from = first + i * HOUR;
    let pop = 20;
    if (rain === "red" && from >= nowMs && from < nowMs + HOUR) pop = 90;
    if (rain === "yellow" && from >= nowMs + 4 * HOUR) pop = 90;
    slots.push({
      start: new Date(from).toISOString(),
      end: new Date(from + HOUR).toISOString(),
      pop,
    });
  }
  return slots;
}

function waterData(water, nowMs) {
  if (water === "missing") {
    return {
      found: false,
      station: "新街橋",
      stream: "新街溪",
      imageUrl: null,
      chart: null,
      liveUrl: RIVER_URL,
      source: RIVER_URL,
    };
  }
  const level = water === "yellow" ? 2.45 : water === "red" ? 2.95 : 0.8;
  const observedMs = water === "stale" ? nowMs - 4 * HOUR : nowMs;
  const observedAt = taipeiStamp(observedMs);
  return {
    found: true,
    station: "新街橋",
    stream: "新街溪",
    level: `${level.toFixed(2)}m`,
    bankHeight: "3.88m",
    observedAt,
    observedAtIso: new Date(observedMs).toISOString(),
    lat: "24.9628",
    lon: "121.23013",
    imageUrl: null,
    chart: {
      station: "新街橋",
      absoluteHeightM: Number((123.893 + level).toFixed(2)),
      currentLevelM: level,
      leftBankM: 4.25,
      rightBankM: 3.88,
      redAlertM: 2.88,
      yellowAlertM: 2.38,
      observedAt,
      found: true,
    },
    liveUrl: RIVER_URL,
    source: RIVER_URL,
  };
}

function buildHistory(nowMs, level) {
  const BASE_LEVEL = 0.8;
  const RISE_HOURS = 12;
  const count = 7 * 24 + 1;
  const riseStart = count - 1 - RISE_HOURS;
  const points = [];
  for (let i = 0; i < count; i++) {
    const at = nowMs - 7 * DAY + i * HOUR;
    // Stay at the base level, then rise to the current level in the last 12 hours.
    const progress = i <= riseStart ? 0 : (i - riseStart) / RISE_HOURS;
    const value = i === count - 1 ? level : Number((BASE_LEVEL + (level - BASE_LEVEL) * progress).toFixed(2));
    points.push([new Date(at).toISOString(), value]);
  }
  return points;
}

function quakeItem({ originMs, untilMs, title, intensity, countyIntensity, magnitude, depthKm, location }) {
  const trigger = quakeTrigger({ intensity, countyIntensity });
  const originAt = new Date(originMs).toISOString();
  return {
    id: originAt,
    originAt,
    until: new Date(untilMs).toISOString(),
    title,
    scope: trigger.scope,
    level: trigger.level,
    intensity,
    countyIntensity,
    magnitude,
    depthKm,
    location,
    imageUrl: QUAKE_IMAGE,
  };
}

function quakeData(quake, quakeAtMs) {
  const untilMs = quakeAtMs + 2 * HOUR;
  const base = { untilMs, magnitude: "4.1", depthKm: "14.9", location: "花蓮縣近海" };
  if (quake === "none") return [];
  if (quake === "county") {
    return [quakeItem({
      ...base, originMs: quakeAtMs, title: "【測試】第 083 號顯著有感地震報告",
      intensity: null, countyIntensity: "3級",
    })];
  }
  if (quake === "strong") {
    return [quakeItem({
      ...base, originMs: quakeAtMs, title: "【測試】第 083 號顯著有感地震報告",
      intensity: "5弱", countyIntensity: "5強", magnitude: "6.2", depthKm: "12.3",
    })];
  }
  if (quake === "multiple") {
    return [
      quakeItem({
        ...base, originMs: quakeAtMs, title: "【測試】第 084 號顯著有感地震報告",
        intensity: "3級", countyIntensity: "4級",
      }),
      quakeItem({
        ...base, originMs: quakeAtMs - 10 * 60_000, title: "【測試】第 083 號顯著有感地震報告",
        intensity: "2級", countyIntensity: "2級",
      }),
    ];
  }
  if (quake === "aftershock") {
    return [
      quakeItem({
        ...base, originMs: quakeAtMs, title: "【測試】第 084 號顯著有感地震報告",
        intensity: "2級", countyIntensity: "2級",
      }),
      quakeItem({
        ...base, originMs: quakeAtMs - 20 * 60_000, title: "【測試】第 083 號顯著有感地震報告",
        intensity: "5弱", countyIntensity: "5弱", magnitude: "6.2", depthKm: "12.3",
      }),
    ];
  }
  return [quakeItem({
    ...base, originMs: quakeAtMs, title: "【測試】第 083 號顯著有感地震報告",
    intensity: "2級", countyIntensity: "2級",
  })];
}

const WARNING_SPECS = {
  heavy: [{ code: "W26-1", name: "大雨特報", area: "中壢區", severe: false }],
  torrential: [{ code: "W26-2", name: "豪雨特報", area: "中壢區", severe: true }],
  storm: [{ code: "W33", name: "大雷雨即時訊息", area: "中壢區", severe: true }],
  wind: [{ code: "W25-1", name: "陸上強風特報（黃色燈號）", area: "中壢區", severe: true }],
  typhoon: [{ code: "TY_WARN", name: "海上陸上颱風警報", area: "臺灣", severe: true }],
  multiple: [
    { code: "W26-2", name: "豪雨特報", area: "中壢區", severe: true },
    { code: "W33", name: "大雷雨即時訊息", area: "中壢區", severe: true },
    { code: "W26-1", name: "大雨特報", area: "中壢區", severe: false },
  ],
};

function warningItems(warning, nowMs) {
  const issuedAt = new Date(nowMs).toISOString();
  const validTo = new Date(nowMs + 6 * HOUR).toISOString();
  return (WARNING_SPECS[warning] || []).map((item) => ({ ...item, issuedAt, validTo }));
}

export function buildData(selection, now, quakeAt = now) {
  const chosen = normalizeSelection(selection);
  const nowMs = toMs(now);
  const quakeAtMs = toMs(quakeAt);
  const water = waterData(chosen.water, nowMs);
  const quakes = quakeData(chosen.quake, quakeAtMs);
  const slots = rainSlots(chosen.rain, nowMs);
  const stale = chosen.system === "stale";
  const generatedAt = new Date(stale ? nowMs - 4 * HOUR : nowMs).toISOString();
  const warningsCheckedAt = new Date(stale ? nowMs - 4 * HOUR : nowMs).toISOString();
  const quakesCheckedAt = new Date(chosen.system === "quakeLate" ? nowMs - HOUR : nowMs).toISOString();
  const historyLevel = water.found ? parseFloat(water.level) : 0.8;

  return {
    summary: {
      weather: {
        station: "農工中心",
        observedAt: taipeiStamp(nowMs),
        current: {
          temperatureC: "16",
          apparentTemperatureC: "17",
          humidityPercent: "97",
          hourlyRainMm: "0.0",
          sunrise: "06:39",
          sunset: "17:16",
        },
        today: {
          highC: 24,
          lowC: 16,
          rainProbabilityPercent: Math.max(...slots.map((slot) => slot.pop)),
        },
        rainSlots: slots,
        source: "https://www.cwa.gov.tw/Data/js/3hr/ChartData_3hr_R_AgriM.js",
      },
      water,
      warnings: {
        items: warningItems(chosen.warning, nowMs),
        checkedAt: warningsCheckedAt,
        source: "https://www.cwa.gov.tw/Data/js/warn/Warning_Content.js",
      },
      generatedAt,
      generatedAtTaipei: taipeiStamp(nowMs).slice(0, 16).replaceAll("-", "/"),
    },
    quakes: { items: quakes, checkedAt: quakesCheckedAt },
    history: buildHistory(nowMs, historyLevel),
  };
}
