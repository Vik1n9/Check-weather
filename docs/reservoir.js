// 石門水庫, read by the page itself from 水利署. The source allows any origin, but it
// refuses or cuts off most requests from Cloudflare and GitHub (2026-12-30), so the
// Worker cannot fetch it. Dataset: https://data.gov.tw/dataset/45501
const API = "https://opendata.wra.gov.tw/api/v2/";
const QUERY = "?sort=_importdate%20asc&format=JSON";
export const RESERVOIR_HOURLY_URL = `${API}2be9044c-6e44-4856-aad5-dd108c2e6679${QUERY}`;
export const RESERVOIR_DAILY_URL = `${API}51023e88-4c76-4dbc-bbb9-470da690d539${QUERY}`;
const RESERVOIR_ID = "10201";
const REFRESH_MS = 6 * 3600_000; // the level changes slowly
const RETRY_MS = 15 * 60_000;
const TIMEOUT_MS = 30_000;
const STORE_KEY = "reservoir";

function number(value) {
  if (value == null || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// Source B's daily capacity and full level, recorded 2026-12-30, when the daily
// source fails: https://opendata.wra.gov.tw/api/v2/51023e88-4c76-4dbc-bbb9-470da690d539?sort=_importdate%20asc&format=JSON
const RESERVOIR_FALLBACK = { name: "石門水庫", capacity: 20526.0, fullLevelM: 245.0 };

function reservoirRecords(payload) {
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.records) ? payload.records : [];
}

// "2026-12-30T11:00:00" in Asia/Taipei (+08:00), without an explicit offset.
function parseReservoirTime(label) {
  const match = String(label ?? "").match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  const [year, month, day, hour, minute, second = 0] = match.slice(1).map(Number);
  const ms = Date.UTC(year, month - 1, day, hour - 8, minute, second);
  if (!Number.isFinite(ms)) return null;
  return {
    ms,
    iso: new Date(ms).toISOString(),
    date: `${match[1]}-${match[2]}-${match[3]}`,
    hm: `${match[4]}:${match[5]}`,
  };
}

export function parseReservoir(hourly, daily) {
  const dailyRow = reservoirRecords(daily)
    .find((record) => String(record?.reservoiridentifier) === RESERVOIR_ID);
  const name = dailyRow?.reservoirname || RESERVOIR_FALLBACK.name;
  const dailyCapacity = number(dailyRow?.capacity);
  const capacity = dailyCapacity != null && dailyCapacity > 0 ? dailyCapacity : RESERVOIR_FALLBACK.capacity;
  const dailyFullLevel = number(dailyRow?.nwlmax);
  const fullLevelM = dailyFullLevel ?? RESERVOIR_FALLBACK.fullLevelM;

  const rows = [];
  for (const record of reservoirRecords(hourly)) {
    if (String(record?.reservoiridentifier) !== RESERVOIR_ID) continue;
    const time = parseReservoirTime(record.observationtime);
    if (!time) continue;
    rows.push({
      time,
      levelM: number(record.waterlevel),
      storage: number(record.effectivewaterstoragecapacity),
    });
  }
  const complete = rows.filter((row) => row.levelM != null && row.storage != null);
  if (!complete.length) throw new Error("找不到石門水庫的水位與蓄水量資料");
  const newest = complete.reduce((best, row) => (row.time.ms > best.time.ms ? row : best));

  const midnight = rows.find((row) =>
    row.time.date === newest.time.date && row.time.hm === "00:00" && row.levelM != null);
  const changeTodayM = midnight
    ? Number((newest.levelM - midnight.levelM).toFixed(2)) || 0
    : null;

  return {
    name,
    levelM: newest.levelM,
    fullLevelM,
    storage: newest.storage,
    capacity,
    percent: Number(Math.min(100, (newest.storage / capacity) * 100).toFixed(1)),
    changeTodayM,
    observedAt: newest.time.iso,
    source: RESERVOIR_HOURLY_URL,
  };
}

async function getRecords(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function readStore(storage) {
  try {
    return JSON.parse(storage.getItem(STORE_KEY)) || {};
  } catch {
    return {};
  }
}

// The last good value, kept over reloads; null before the first one.
export const storedReservoir = (storage) => readStore(storage).value ?? null;

// Ask the source when the value is six hours old, and 15 minutes after a failure.
export async function refreshReservoir(storage) {
  const store = readStore(storage);
  const now = Date.now();
  const within = (at, ms) => Math.abs(now - at) < ms;
  if (within(store.checkedAt, REFRESH_MS) || within(store.triedAt, RETRY_MS)) return store.value ?? null;
  const save = (next) => storage.setItem(STORE_KEY, JSON.stringify(next));
  save({ ...store, triedAt: now }); // first, so that a poll during the request does not ask again
  try {
    const [hourly, daily] = await Promise.all([
      getRecords(RESERVOIR_HOURLY_URL),
      getRecords(RESERVOIR_DAILY_URL).catch(() => null), // has recorded fallback values
    ]);
    const value = parseReservoir(hourly, daily);
    save({ value, checkedAt: now, triedAt: now });
    return value;
  } catch (error) {
    console.warn(`[reservoir] ${error.message}`);
    return store.value ?? null;
  }
}
