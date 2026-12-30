// Shared data-source logic for Check-weather.
// Imported by the Cloudflare Worker, the Actions prefetch script and the local dev
// server, so it sticks to web-standard APIs (no node:* imports).

import { intensityRank } from "../docs/alert.js";

export const CWA_CHART_URL = "https://www.cwa.gov.tw/Data/js/3hr/ChartData_3hr_R_AgriM.js";
export const CWA_GT_URL = "https://www.cwa.gov.tw/Data/js/GT/TableData_GT_R_AgriM.js";
export const CWA_RADAR_LIST_URL = "https://www.cwa.gov.tw/Data/js/obs_img/Observe_radar.js";
export const CWA_RADAR_BASE_URL = "https://www.cwa.gov.tw/Data/radar/";
export const WATER_URL = "https://winfo.tycg.gov.tw/tysafep/Webpage/water.aspx";
// The 新街橋 river-stage station (level + cross-section popup) lives on the map
// home page, not water.aspx (which only lists reservoirs / 溪流水位站 без 新街橋).
export const RIVER_URL = "https://winfo.tycg.gov.tw/tysafep/Default.aspx";
// The map's own POI feed for 本局水位 (river-stage) stations. Each station carries
// the same info the official map popup shows when you click its marker — water
// level, bank height, observed time, and the live station image (剖面/即時影像).
export const WATER_POI_URL =
  "https://winfo.tycg.gov.tw/tysafep/json/proxy.ashx?op=GetAlertInfoPOI&type=WStation";
// The map / water.aspx「詳細資訊」cross-section popup (水位圖) is served by this
// D3 page, keyed by the station's internal `no`. It carries everything the
// official 剖面圖 shows: 海拔高, 左右岸高度, 黃/紅警戒水位, 封橋警戒線, the current
// level, and the 3-hour 水位/雨量 history series. Unlike the map page it is a
// plain HTML page we can scrape server-side.
export const WATER_CHART_BASE =
  "https://winfo.tycg.gov.tw/TYSAMOBILE/DataReview/D3_reservior_mountain.aspx";
// 桃園市政府開放資料「桃園市政府自建水位站」(https://data.gov.tw/dataset/178962):
// the same stations, ids and live readings as winfo.tycg.gov.tw, on a host that
// also answers from outside Taiwan. winfo has been unreachable from the Actions
// runners since 2026-10-28, so this is what keeps the water cards alive.
export const WATER_OPENDATA_URL =
  "https://opendata.tycg.gov.tw/api/dataset/eade228b-9206-4497-9b8d-2ce88f5f3d22/resource/7fe24929-eedd-466c-89ae-6fc0b22b1467/download";
// Per-station逐三小時 forecast module (contains 降雨機率 / probability of precipitation).
export const CWA_AGRIM_3HR_BASE = "https://www.cwa.gov.tw/V8/C/L/AgriM/MOD/3hr/";
// 台電今日負載與備轉容量（每 10 分鐘更新，約在整點後 4 分鐘發布）。
export const POWER_URL = "https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json";
// 水利署石門水庫（識別碼 10201）：每小時水位與有效蓄水量，及每日滿水位與容量。
export const RESERVOIR_HOURLY_URL =
  "https://opendata.wra.gov.tw/api/v2/2be9044c-6e44-4856-aad5-dd108c2e6679?sort=_importdate%20asc&format=JSON";
export const RESERVOIR_DAILY_URL =
  "https://opendata.wra.gov.tw/api/v2/51023e88-4c76-4dbc-bbb9-470da690d539?sort=_importdate%20asc&format=JSON";
export const RESERVOIR_ID = "10201";

// 警特報：the script behind every CWA page's warning menu (titles, 發布時間,
// 有效時間), plus the per-township list for 桃園市 (county id 68).
export const CWA_WARN_CONTENT_URL = "https://www.cwa.gov.tw/Data/js/warn/Warning_Content.js";
export const CWA_WARN_TOWN_URL = "https://www.cwa.gov.tw/Data/js/warn/Warning_68.js";

export const TARGET_PID = "M024";
// 農工中心 and 新街橋 are both in 中壢區, so warnings are matched to that township.
export const TARGET_COUNTY = "桃園市";
export const TARGET_TOWN = { id: "6800200", name: "中壢區" };
export const TARGET_STATION = "新街橋";
export const FALLBACK_STATIONS = ["觀新橋"];
// 新街橋's internal station id in the 本局列管水位站 list. Derived once from
// water.aspx (ddlStation=2 →「詳細資訊」`<a class="modal-box" id=…>`), which the
// page turns into D3_reservior_mountain.aspx?no=<id>. Station ids are stable.
export const TARGET_STATION_NO = "20160519140201";
// Fixed 新街橋 survey values the open-data feed leaves out. Identical in all 861
// winfo cross-sections prefetched 2026-06 ~ 2026-10; gaugeZeroM is the constant
// difference between 水位海拔高 and 水位.
export const TARGET_STATION_SURVEY = {
  stream: "新街溪",
  leftBankM: 4.25,
  rightBankM: 3.88,
  gaugeZeroM: 123.893,
};

const cache = new Map();

// Lets tests isolate the module-level fetch cache between runs.
export function clearFetchCache() {
  cache.clear();
}

export function htmlText(input = "") {
  return input
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&le;/g, "<=")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export async function fetchText(url, options = {}, ttlMs = 60_000) {
  const key = `${options.method || "GET"}:${url}:${options.body || ""}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.time < ttlMs) return cached.text;

  const response = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    ...options,
    headers: {
      "User-Agent": "Mozilla/5.0 watcher local dashboard",
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    throw new Error(`Fetch failed ${response.status} for ${url}`);
  }
  const text = await response.text();
  cache.set(key, { time: Date.now(), text });
  return text;
}

// 氣象署 publishes data as scripts of plain `var NAME = <literal>;` statements.
// Read one of those literals without executing the script (Workers forbid eval).
// With `key`, only that member is parsed, which keeps the ~400 KB forecast file
// cheap. Throws on anything that is not a literal; undefined if absent.
export function readScriptVar(script, name, key) {
  const decl = new RegExp(`\\bvar\\s+${name}\\s*=\\s*`).exec(script);
  if (!decl) return undefined;
  let i = decl.index + decl[0].length;
  if (key != null) {
    const end = script.indexOf("\nvar ", i);
    const at = script.indexOf(`'${key}':`, i);
    if (at < 0 || (end >= 0 && at > end)) return undefined;
    i = at + key.length + 3;
  }

  const ESCAPES = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
  const fail = () => {
    throw new Error(`Unexpected data format in ${name} at ${i}: ${script.slice(i, i + 20)}`);
  };
  const skip = () => {
    for (;;) {
      while (/\s/.test(script[i] ?? "")) i += 1;
      if (script.startsWith("//", i)) i = (script.indexOf("\n", i) + 1) || script.length;
      else if (script.startsWith("/*", i)) i = (script.indexOf("*/", i) + 2) || script.length;
      else return script[i];
    }
  };
  const string = () => {
    const quote = script[i];
    const start = (i += 1);
    while (script[i] !== quote) {
      if (i >= script.length) fail();
      i += script[i] === "\\" ? 2 : 1;
    }
    const raw = script.slice(start, i);
    i += 1;
    return raw.includes("\\")
      ? raw.replace(/\\(?:u([\da-fA-F]{4})|x([\da-fA-F]{2})|([\s\S]))/g, (_, u, x, c) =>
        (c == null ? String.fromCharCode(parseInt(u ?? x, 16)) : c === "\n" ? "" : ESCAPES[c] ?? c))
      : raw;
  };
  const word = () => {
    const start = i;
    while (/[\w.$+-]/.test(script[i] ?? "")) i += 1;
    return script.slice(start, i) || fail();
  };
  const value = () => {
    const c = skip();
    if (c === "'" || c === '"') {
      let s = string();
      while (skip() === "+") {
        i += 1;
        if (!/['"]/.test(skip() ?? "")) fail();
        s += string();
      }
      return s;
    }
    if (c === "[") {
      const list = [];
      for (i += 1; skip() !== "]";) {
        list.push(value());
        if (skip() === ",") i += 1;
        else if (script[i] !== "]") fail();
      }
      i += 1;
      return list;
    }
    if (c === "{") {
      const object = {};
      for (i += 1; skip() !== "}";) {
        const k = /['"]/.test(script[i]) ? string() : word();
        if (skip() !== ":") fail();
        i += 1;
        object[k] = value();
        if (skip() === ",") i += 1;
        else if (script[i] !== "}") fail();
      }
      i += 1;
      return object;
    }
    const w = word();
    if (w === "true" || w === "false") return w === "true";
    if (w === "null") return null;
    return Number.isFinite(Number(w)) ? Number(w) : fail();
  };
  return value();
}

// "2026/12/29 23:30" in Taipei. Taiwan is UTC+8 all year; plain arithmetic avoids
// the ~10 ms cold start of Intl, the whole CPU allowance of a free Worker run.
export function taipeiClock(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ").replaceAll("-", "/");
}

export function parseCwaTime(label) {
  const clean = htmlText(label);
  const match = clean.match(/^(\d{2})\s+(\d{2}\/\d{2})\s*\(([^)]+)\)/);
  return {
    raw: clean,
    hour: match ? `${match[1]}:00` : clean,
    date: match ? match[2] : "",
    weekday: match ? match[3] : "",
  };
}

export async function getWeather() {
  const [chartScript, gtScript] = await Promise.all([
    fetchText(CWA_CHART_URL),
    fetchText(CWA_GT_URL),
  ]);
  const station = readScriptVar(chartScript, "TempArray_3hr", TARGET_PID);
  if (!station) throw new Error(`CWA station ${TARGET_PID} not found`);

  const times = readScriptVar(chartScript, "Time_3hr")?.C || [];
  const items = times.map((label, index) => {
    const wx = station.Wx.C[index] || ["", "無資料"];
    return {
      ...parseCwaTime(label),
      temperatureC: station.C.T[index],
      apparentTemperatureC: station.C.AT[index],
      weather: wx[1],
      weatherCode: wx[0],
    };
  });

  const now = readScriptVar(gtScript, "GT", TARGET_PID) || {};
  return {
    station: "農工中心",
    pid: TARGET_PID,
    source: CWA_CHART_URL,
    observedAt: htmlText(readScriptVar(gtScript, "GT_Time")?.C || ""),
    current: {
      temperatureC: now.C_T,
      apparentTemperatureC: now.C_AT,
      humidityPercent: now.RH,
      hourlyRainMm: now.Rain,
      sunrise: now.Sunrise,
      sunset: now.Sunset,
    },
    forecast: items,
    updatedAt: new Date().toISOString(),
  };
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`${name}=["']([^"']*)`, "i"));
  return match ? match[1] : "";
}

export function collectInputs(html) {
  const params = new URLSearchParams();
  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = match[0];
    const name = attr(tag, "name");
    if (!name) continue;
    const type = attr(tag, "type").toLowerCase();
    if (["submit", "button", "image"].includes(type)) continue;
    params.set(name, attr(tag, "value"));
  }
  return params;
}

export async function fetchWaterPage(stationType = "2") {
  const firstHtml = await fetchText(WATER_URL, {}, 30_000);
  const params = collectInputs(firstHtml);
  params.set("__EVENTTARGET", "");
  params.set("__EVENTARGUMENT", "");
  params.set("__LASTFOCUS", "");
  params.set("ctl00$CPH_Content$ddlStation", stationType);
  params.set("ctl00$CPH_Content$btnSearch", "查詢");
  params.set("ctl00$CPH_Content$hidField", "");
  params.set("ctl00$CPH_Content$hidSequence", "ASC");

  const body = params.toString();
  return fetchText(
    WATER_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(Buffer.byteLength(body)),
        Origin: "https://winfo.tycg.gov.tw",
        Referer: WATER_URL,
      },
      body,
    },
    30_000,
  );
}

export function parseWaterRows(html) {
  const rows = [];
  for (const match of html.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const rowHtml = match[0];
    const text = htmlText(rowHtml);
    if (!text || text.includes("查詢類別") || text.includes("溪流 水位站")) continue;
    const meters = [...text.matchAll(/(-?\d+(?:\.\d+)?)\s*m/g)].map((m) => `${m[1]}m`);
    if (!meters.length) continue;

    const cells = [...rowHtml.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => htmlText(m[1]));
    const stationCell = cells.find((cell) => /橋|站|水位|水門|滯洪池/.test(cell) && !/^\d/.test(cell));
    rows.push({
      text,
      stream: cells[0] || "",
      station: stationCell || "",
      waterLevel: meters[0],
      leftBankHeight: meters[1] || "",
      rightBankHeight: meters[2] || "",
    });
  }

  const sidePattern =
    /<span id="repWater2_labSTREAM_(\d+)">([\s\S]*?)<\/span>[\s\S]*?<span id="repWater2_labLocationTitle_\1">([\s\S]*?)<\/span>[\s\S]*?<span id="repWater2_labWater2_\1">([\s\S]*?)<\/span>/g;
  for (const match of html.matchAll(sidePattern)) {
    rows.push({
      text: `${htmlText(match[2])} ${htmlText(match[3])} ${htmlText(match[4])}`,
      stream: htmlText(match[2]),
      station: htmlText(match[3]),
      waterLevel: htmlText(match[4]),
      leftBankHeight: "",
      rightBankHeight: "",
    });
  }
  return rows;
}

export function findWaterStation(rows) {
  const exact = rows.find((row) => row.station === TARGET_STATION || row.text.includes(TARGET_STATION));
  if (exact) return { row: exact, fallback: false, requestedStation: TARGET_STATION };

  for (const fallbackName of FALLBACK_STATIONS) {
    const fallback = rows.find((row) => row.station === fallbackName || row.text.includes(fallbackName));
    if (fallback) return { row: fallback, fallback: true, requestedStation: TARGET_STATION };
  }
  return { row: null, fallback: false, requestedStation: TARGET_STATION };
}

export async function getWater() {
  const html = await fetchWaterPage("2");
  const rows = parseWaterRows(html);
  const match = findWaterStation(rows);
  if (!match.row) {
    return {
      station: TARGET_STATION,
      found: false,
      source: WATER_URL,
      candidates: rows.slice(0, 20).map((row) => row.station).filter(Boolean),
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    station: match.row.station,
    requestedStation: match.requestedStation,
    fallbackUsed: match.fallback,
    stream: match.row.stream,
    waterLevel: match.row.waterLevel,
    leftBankHeight: match.row.leftBankHeight,
    rightBankHeight: match.row.rightBankHeight,
    found: true,
    source: WATER_URL,
    updatedAt: new Date().toISOString(),
  };
}

// ---- River-stage stations (Default.aspx map repeater) ---------------------
// Each station is an entry in the `repWater2` repeater, with fields split
// across spans/inputs sharing a numeric suffix (…_<index>). Stitch them back
// together by that index so field order on the page does not matter.
export function parseRiverStations(html) {
  const byIndex = new Map();
  const slot = (i) => {
    if (!byIndex.has(i)) byIndex.set(i, { index: i });
    return byIndex.get(i);
  };

  for (const m of html.matchAll(/repWater2_labSTREAM_(\d+)"[^>]*>([\s\S]*?)<\/span>/g))
    slot(m[1]).stream = htmlText(m[2]);
  for (const m of html.matchAll(/repWater2_hlkLocationTitle_(\d+)"[^>]*>([\s\S]*?)<\/a>/g))
    slot(m[1]).station = htmlText(m[2]);
  for (const m of html.matchAll(/repWater2_labWater2_(\d+)"[^>]*>([\s\S]*?)<\/span>/g))
    slot(m[1]).waterLevel = htmlText(m[2]);
  for (const m of html.matchAll(/repWater2_hidLat_(\d+)"[^>]*value="([^"]*)"/g))
    slot(m[1]).lat = m[2];
  for (const m of html.matchAll(/repWater2_hidLon_(\d+)"[^>]*value="([^"]*)"/g))
    slot(m[1]).lon = m[2];
  for (const m of html.matchAll(/repWater2_imgLevel_(\d+)"[^>]*src="([^"]*)"/g))
    slot(m[1]).levelImg = m[2];

  return [...byIndex.values()].filter((s) => s.station);
}

export async function getRiverStation(name = TARGET_STATION) {
  const html = await fetchText(RIVER_URL, {}, 60_000);
  const stations = parseRiverStations(html);
  const row =
    stations.find((s) => s.station === name) ||
    stations.find((s) => s.station.includes(name));
  if (!row) {
    return {
      station: name,
      found: false,
      source: RIVER_URL,
      candidates: stations.slice(0, 20).map((s) => s.station).filter(Boolean),
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    station: row.station,
    stream: row.stream,
    waterLevel: row.waterLevel,
    lat: row.lat,
    lon: row.lon,
    levelImg: row.levelImg,
    found: true,
    source: RIVER_URL,
    updatedAt: new Date().toISOString(),
  };
}

// ---- River-stage station live detail (map POI feed) -----------------------
// The official map shows, for each 本局水位 station, a popup with its current
// reading and a live station image. We read that straight from the POI feed so
// the page can surface the correct station directly, instead of sending the
// user to the map to hunt for it.
export function parseWStationDetail(item) {
  const desc = item?.Description || "";
  const grab = (re) => {
    const m = desc.match(re);
    return m ? htmlText(m[1]) : "";
  };
  const img = desc.match(/<img[^>]*\bsrc=["']([^"']+)["']/i);
  return {
    station: item?.Name || "",
    level: grab(/高度水位[：:]\s*([^<\r\n]+)/),
    bankHeight: grab(/河岸高度[：:]\s*([^<\r\n]+)/),
    observedAt: grab(/資料時間[：:]\s*([^<\r\n]+)/),
    imageUrl: img ? img[1] : "",
    lat: item?.Latitude != null ? String(item.Latitude) : "",
    lon: item?.Longitude != null ? String(item.Longitude) : "",
  };
}

export async function getWaterStationPOI(name = TARGET_STATION) {
  const txt = await fetchText(WATER_POI_URL, {}, 60_000);
  let list = [];
  try {
    list = JSON.parse(txt);
  } catch {
    list = [];
  }
  const item =
    list.find((s) => s?.Name === name) ||
    list.find((s) => (s?.Name || "").includes(name));
  if (!item) {
    return {
      station: name,
      found: false,
      source: WATER_POI_URL,
      candidates: list.slice(0, 20).map((s) => s?.Name).filter(Boolean),
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    ...parseWStationDetail(item),
    found: true,
    source: WATER_POI_URL,
    updatedAt: new Date().toISOString(),
  };
}

// ---- 地震報告 (earthquakes felt in 中壢 or 桃園市) ----------------------------------
export const QUAKE_STATION = "中壢"; // 氣象署 has two stations of this name, NCU and NCUH
// Either is enough, the level itself included. The second also covers a 中壢 station
// that failed, and so is missing from the report, in a strong earthquake.
export const QUAKE_MIN_INTENSITY = 2; // 震度 at the station
export const QUAKE_MIN_COUNTY_INTENSITY = 3; // 最大震度 in 桃園市
export const CWA_QUAKE_LIST_URL = "https://www.cwa.gov.tw/V8/C/E/MOD/EQ_ROW.html";
export const SCWEB_HOME_URL = "https://scweb.cwa.gov.tw/";
export const SCWEB_DETAIL_BASE = "https://scweb.cwa.gov.tw/zh-tw/earthquake/details/";
export const SCWEB_IMAGE_BASE = "https://scweb.cwa.gov.tw/webdata/OLDEQ/";
export const NCDR_FEED_URL = "https://alerts.ncdr.nat.gov.tw/RssAtomFeed.ashx?AlertType=6";
export const QUAKE_CRON = "*/5 * * * *"; // as written in wrangler.jsonc
export const QUAKE_ALERT_MS = 2 * 3600_000; // how long one stays on the dashboard
export const BACKUP_CHECK_MS = 55 * 60_000;

const NCDR_MIN_INTERVAL_MS = 3000; // the site allows one request per 3 seconds
let ncdrLastRequestAt = 0;

// The latest reports, newest first. The page name carries 民國年, report number and
// origin time: EQ115083-1221-172337.html. The number may be assigned later, so the
// id is the origin time alone.
export function parseQuakeList(html) {
  const names = new Set(String(html).match(/\/V8\/C\/E\/EQ\/EQ\d{6}-\d{4}-\d{6}\.html/g));
  if (!names.size) throw new Error("地震列表格式改變，找不到任何地震報告");
  return [...names].map((path) => {
    const [year, mo, d, h, mi, s] = path
      .match(/EQ(\d{3})\d{3}-(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/).slice(1).map(Number);
    const originAt = new Date(Date.UTC(year + 1911, mo - 1, d, h - 8, mi, s)).toISOString();
    return { id: originAt, originAt, url: `https://www.cwa.gov.tw${path}` };
  });
}

// scweb details links carry the origin time plus magnitude x10 and report number:
// 2026122117233741083 = 2026-12-21 17:23:37, M4.1, report 083. The id is the
// origin time, the same ISO string parseQuakeList() makes.
export function parseScwebList(html) {
  const ids = new Set();
  for (const match of String(html).matchAll(/\/zh-tw\/earthquake\/details\/(\d{16}(?:\d{3})?)(?=["'?#\/\s<]|$)/gi))
    ids.add(match[1]);
  if (!ids.size) throw new Error("地震列表格式改變，找不到任何地震報告");
  return [...ids].map((raw) => {
    const [y, mo, d, h, mi, s] = [raw.slice(0, 4), raw.slice(4, 6), raw.slice(6, 8),
      raw.slice(8, 10), raw.slice(10, 12), raw.slice(12, 14)].map(Number);
    const originAt = new Date(Date.UTC(y, mo - 1, d, h - 8, mi, s)).toISOString();
    return { id: originAt, originAt, url: `${SCWEB_DETAIL_BASE}${raw}` };
  });
}

// scweb shows levels with a space ("4 級", "5 弱"); keep the existing CWA form.
function normalizeIntensity(raw) {
  const clean = String(raw).replace(/\s+/g, "");
  const match = clean.match(/^(\d)([弱強])?級?$/);
  return match ? `${match[1]}${match[2] ?? "級"}` : clean;
}

// scweb detail page: the same report data as the CWA page, with county blocks.
export function parseScwebReport(html, scwebId = "", station = QUAKE_STATION, county = TARGET_COUNTY) {
  const page = String(html);
  const fields = {};
  for (const match of page.matchAll(/<span class="title">([\s\S]*?)<\/span>\s*<div class="text">([\s\S]*?)<\/div>/gi)) {
    const key = htmlText(match[1]).replace(/[：:]\s*$/, "");
    fields[key] = htmlText(match[2]);
  }
  const magnitude = fields["芮氏規模"]?.match(/[\d.]+/)?.[0] ?? null;
  const depthKm = fields["地震深度"]?.match(/[\d.]+/)?.[0] ?? null;
  const location = fields["相對位置"]?.match(/[（(]位於([^）)]+)[）)]/)?.[1]?.trim() ?? null;
  if (!magnitude || !page.includes("地區最大震度") || !page.includes("eqResultLevelOpen"))
    throw new Error("地震報告格式改變，讀不到規模或震度");

  const level = "(\\d(?:\\s*[弱強])?\\s*級?)";
  const countyRaw = page.match(new RegExp(`${county}地區最大震度\\s*${level}`))?.[1];
  const readings = [];
  for (const match of page.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
    const item = htmlText(match[1]);
    const hit = item.match(/^(.+?)\s+(\d(?:\s*[弱強])?\s*級?)$/);
    if (hit && hit[1].replace(/\s/g, "") === station) readings.push(normalizeIntensity(hit[2]));
  }
  readings.sort((a, b) => intensityRank(b) - intensityRank(a));
  const reportNo = page.match(/class="title eqResultBoxHead">\s*第\s*(\d+)\s*號/)?.[1];
  const rawId = scwebId
    || page.match(/\/webdata\/OLDEQ\/\d{6}\/(\d{16}(?:\d{3})?)_[A-Za-z]+\.(?:png|gif)/)?.[1]
    || page.match(/\/earthquake\/Imgs\/(\d{16}(?:\d{3})?)/)?.[1]
    || "";
  const imageUrl = rawId ? `${SCWEB_IMAGE_BASE}${rawId.slice(0, 6)}/${rawId}_H.png` : null;
  return {
    title: reportNo ? `第 ${reportNo} 號地震報告` : "地震報告",
    intensity: readings[0] ?? null,
    countyIntensity: countyRaw ? normalizeIntensity(countyRaw) : null,
    magnitude,
    depthKm,
    location,
    imageUrl,
  };
}

// NCDR Atom feed: one entry per report; the CAP link has the full details.
export function parseNcdrFeed(xml) {
  const text = String(xml);
  if (!/<feed\b[^>]*>[\s\S]*<\/feed>/i.test(text) && !/<feed\b[^>]*\/>/i.test(text))
    throw new Error("NCDR 地震列表格式改變");
  const entries = [];
  for (const match of text.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const body = match[1];
    const rawId = body.match(/<id>\s*([\s\S]*?)\s*<\/id>/i)?.[1]?.trim();
    const link = body.match(/<link\b[^>]*\bhref=["']([^"']+)["']/i)?.[1];
    const time = rawId?.match(/(\d{4})-(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
    if (!time || !link) throw new Error("NCDR 地震列表格式改變");
    const [y, mo, d, h, mi, s] = time.slice(1).map(Number);
    const originAt = new Date(Date.UTC(y, mo - 1, d, h - 8, mi, s)).toISOString();
    entries.push({ id: originAt, originAt, url: link });
  }
  return entries;
}

// NCDR CAP: county intensities only, so station intensity stays null.
export function parseNcdrCap(xml, county = TARGET_COUNTY) {
  const text = String(xml);
  if (!/<alert\b/i.test(text)) throw new Error("NCDR 地震報告格式改變");
  const params = {};
  const localMax = [];
  for (const match of text.matchAll(/<parameter\b[^>]*>([\s\S]*?)<\/parameter>/gi)) {
    const body = match[1];
    const name = htmlText(body.match(/<valueName>([\s\S]*?)<\/valueName>/i)?.[1] ?? "");
    const value = htmlText(body.match(/<value>([\s\S]*?)<\/value>/i)?.[1] ?? "");
    if (name === "LocalMaxIntensity") localMax.push(value);
    else if (name) params[name] = value;
  }
  const originMs = Date.parse(params.EventOriginTime ?? "");
  const magnitude = params.EventMagnitudeDescription?.match(/[\d.]+/)?.[0] ?? null;
  const depthKm = params.EventDepth?.match(/[\d.]+/)?.[0] ?? null;
  const location = params.EventLocationName ?? null;
  if (!Number.isFinite(originMs) || !magnitude || !localMax.length)
    throw new Error("NCDR 地震報告格式改變");

  const levels = [];
  for (const raw of localMax) {
    const [levelPart, countyPart] = raw.split(";").map((part) => part.trim());
    const name = (countyPart ?? "").replace(/^["']|["']$/g, "");
    if (name === county) levels.push(normalizeIntensity(levelPart));
  }
  levels.sort((a, b) => intensityRank(b) - intensityRank(a));
  let imageUrl = null;
  for (const match of text.matchAll(/<resource\b[^>]*>([\s\S]*?)<\/resource>/gi)) {
    const body = match[1];
    const desc = htmlText(body.match(/<resourceDesc>([\s\S]*?)<\/resourceDesc>/i)?.[1] ?? "");
    if (desc.includes("地震報告圖")) {
      imageUrl = htmlText(body.match(/<uri>([\s\S]*?)<\/uri>/i)?.[1] ?? "") || null;
      break;
    }
  }
  const originAt = new Date(originMs).toISOString();
  const title = htmlText(text.match(/<headline>([\s\S]*?)<\/headline>/i)?.[1] ?? "") || "地震報告";
  return {
    id: originAt,
    originAt,
    title,
    intensity: null,
    countyIntensity: levels[0] ?? null,
    magnitude,
    depthKm,
    location,
    imageUrl,
  };
}

// Space NCDR requests, and skip the wait when fetchText already has a fresh copy.
async function fetchNcdr(url) {
  const cached = cache.get(`GET:${url}:`);
  if (cached && Date.now() - cached.time < 60_000) return cached.text;
  const now = Date.now();
  if (ncdrLastRequestAt && now >= ncdrLastRequestAt) {
    const wait = ncdrLastRequestAt + NCDR_MIN_INTERVAL_MS - now;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  ncdrLastRequestAt = Date.now();
  return fetchText(url);
}

// One report page. `intensity` is the reading at the station (the highest, if
// several share the name), null when it is not listed, i.e. nothing was felt there.
export function parseQuakeReport(html, station = QUAKE_STATION, county = TARGET_COUNTY) {
  const page = String(html);
  // <span class="span_location" title="站碼：NCU">中壢 2級</span>
  const readings = [...page.matchAll(/title="站碼：[^"]*">([^<]*?)\s*(\d[弱強]?級?)\s*</g)]
    .filter(([, name]) => name.replace(/\s/g, "") === station)
    .map(([, , level]) => level)
    .sort((a, b) => intensityRank(b) - intensityRank(a));
  const pick = (pattern) => page.match(pattern)?.[1].trim() ?? null;
  const magnitude = pick(/芮氏規模：\s*([\d.]+)/);
  if (!magnitude || !page.includes("地區最大震度") || !page.includes("站碼：")) throw new Error("地震報告格式改變，讀不到規模或震度");
  return {
    title: pick(/<h3[^>]*>([^<]*地震報告)<\/h3>/) ?? "地震報告",
    intensity: readings[0] ?? null,
    countyIntensity: pick(new RegExp(`${county}地區最大震度\\s*([^<\\s]+)`)),
    magnitude,
    depthKm: pick(/地震深度：\s*([\d.]+)/),
    location: pick(/即在[^<]*?位於([^<]+)</),
    // 地震報告圖: map, parameters and intensities on one 1280×960 picture.
    imageUrl: pick(/property="og:image" content="(https:\/\/www\.cwa\.gov\.tw\/Data\/earthquake\/[^"]+)"/),
  };
}

// What a report is shown for, as { scope, level }; null when it is too weak.
export function quakeTrigger({ intensity, countyIntensity }) {
  if (intensity && intensityRank(intensity) >= QUAKE_MIN_INTENSITY)
    return { scope: `${QUAKE_STATION}震度`, level: intensity };
  if (countyIntensity && intensityRank(countyIntensity) >= QUAKE_MIN_COUNTY_INTENSITY)
    return { scope: `${TARGET_COUNTY}最大震度`, level: countyIntensity };
  return null;
}

// Quakes strong enough here that are still to be shown. `previous` is the last
// result: it keeps the time each quake was first seen, from which its display
// time counts. Reports are read again on every run, as 氣象署 may revise them.
// Fallbacks are only read for what the earlier sources could not give us.
export async function getQuakes(previous, now = Date.now()) {
  const items = new Map((previous?.items ?? []).map((q) => [q.id, { source: "cwa", ...q }]));
  const resolved = new Set();
  const isRecent = (q) => now - Date.parse(q.originAt) < QUAKE_ALERT_MS;
  const applyReport = (q, parsed, source) => {
    const id = q.id;
    resolved.add(id);
    const value = { ...q, ...parsed, source };
    const trigger = quakeTrigger(value);
    if (trigger) {
      const until = items.get(id)?.until ?? new Date(now + QUAKE_ALERT_MS).toISOString();
      items.set(id, { ...value, ...trigger, until });
    } else items.delete(id);
  };

  let wwwRecent = null;
  const missingWww = [];
  try {
    wwwRecent = parseQuakeList(await fetchText(CWA_QUAKE_LIST_URL)).filter(isRecent);
  } catch (error) {
    console.error(`[quake] cwa list: ${error.message}`);
  }
  if (wwwRecent) {
    const results = await Promise.allSettled(
      wwwRecent.map(async (q) => ({ ...q, ...parseQuakeReport(await fetchText(q.url)) })),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") applyReport(wwwRecent[index], result.value, "cwa");
      else {
        missingWww.push(wwwRecent[index]);
        console.error(`[quake] cwa report: ${result.reason?.message}`);
      }
    });
  }

  let complete = wwwRecent !== null && missingWww.length === 0;

  if (!complete) {
    try {
      const scwebRecent = parseScwebList(await fetchText(SCWEB_HOME_URL)).filter(isRecent);
      let targets;
      if (wwwRecent === null) targets = scwebRecent;
      else {
        const byId = new Map(scwebRecent.map((q) => [q.id, q]));
        targets = missingWww.map((q) => byId.get(q.id)).filter(Boolean);
      }
      const results = await Promise.allSettled(
        targets.map(async (q) => ({
          q,
          parsed: parseScwebReport(await fetchText(q.url), q.url.split("/").pop()),
        })),
      );
      for (const result of results) {
        if (result.status === "fulfilled") applyReport(result.value.q, result.value.parsed, "scweb");
        else console.error(`[quake] scweb report: ${result.reason?.message}`);
      }
      complete = wwwRecent === null
        ? results.every((result) => result.status === "fulfilled")
        : missingWww.every((q) => resolved.has(q.id));
    } catch (error) {
      console.error(`[quake] scweb list: ${error.message}`);
    }
  }

  if (!complete) {
    try {
      const entries = parseNcdrFeed(await fetchNcdr(NCDR_FEED_URL)).filter(isRecent);
      for (const entry of entries) {
        if (resolved.has(entry.id)) continue;
        try {
          const cap = parseNcdrCap(await fetchNcdr(entry.url));
          if (resolved.has(cap.id)) continue;
          const stored = items.get(cap.id);
          // Keep a richer cwa/scweb reading; NCDR only updates its own quakes.
          if (stored && stored.source !== "ncdr") continue;
          const trigger = quakeTrigger(cap);
          // No station intensity: NCDR can add or keep a quake, never remove one.
          if (!trigger) continue;
          const until = stored?.until ?? new Date(now + QUAKE_ALERT_MS).toISOString();
          items.set(cap.id, { ...entry, ...cap, ...trigger, until, source: "ncdr" });
          resolved.add(cap.id);
        } catch (error) {
          console.error(`[quake] ncdr report: ${error.message}`);
        }
      }
    } catch (error) {
      console.error(`[quake] ncdr feed: ${error.message}`);
    }
  }

  return {
    items: [...items.values()].filter((q) => Date.parse(q.until) > now).sort((a, b) => b.id.localeCompare(a.id)),
    // NCDR alone cannot make this complete: it does not list the small quakes.
    checkedAt: complete ? new Date(now).toISOString() : previous?.checkedAt ?? null,
  };
}

// Hourly health check for the two backups, so a broken one is noticed even
// when the main source works. Success times stay at the last successful read.
export async function checkBackups(previous, now = Date.now()) {
  const old = previous;
  const at = typeof now === "number" ? now : now.getTime();
  if (old?.triedAt && at - Date.parse(old.triedAt) <= BACKUP_CHECK_MS) return old;
  const triedAt = new Date(at).toISOString();
  const [scweb, ncdr] = await Promise.all([
    fetchText(SCWEB_HOME_URL).then(parseScwebList).then(
      () => triedAt,
      (error) => {
        console.error(`[quake] backup scweb: ${error.message}`);
        return old?.scweb ?? null;
      },
    ),
    fetchNcdr(NCDR_FEED_URL).then(parseNcdrFeed).then(
      () => triedAt,
      (error) => {
        console.error(`[quake] backup ncdr: ${error.message}`);
        return old?.ncdr ?? null;
      },
    ),
  ]);
  return { triedAt, scweb, ncdr };
}

// One still from the station camera. `?live=1` may answer with an endless stream,
// so both time and type are checked. Throws when there is no usable image.
export async function getCameraSnapshot(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    headers: { "User-Agent": "Mozilla/5.0 watcher local dashboard" },
  });
  const type = response.headers.get("Content-Type") || "";
  if (!response.ok || !/^image\/(jpeg|png|webp|gif)\b/i.test(type)) {
    await response.body?.cancel();
    throw new Error(`camera answered ${response.status} ${type || "without a type"}`);
  }
  const body = await response.arrayBuffer();
  if (!body.byteLength) throw new Error("camera answered an empty image");
  return { type, body };
}

// ---- River-stage cross-section (水位圖, D3_reservior_mountain.aspx) ---------
// The detail page embeds every value the official 剖面圖 draws as plain inline
// JS: config1.* for the banks / alert levels / current reading, and var arrays
// for the 3-hour 水位 / 海拔高 / 雨量 history. We pull them with simple regexes.
export function parseWaterChart(html) {
  const text = (re) => {
    const m = html.match(re);
    return m ? htmlText(m[1]) : "";
  };
  const num = (re) => {
    const m = html.match(re);
    const v = m ? Number(m[1]) : NaN;
    return Number.isFinite(v) ? v : null;
  };
  const series = (name) => {
    const m = html.match(new RegExp(`var\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]`));
    if (!m) return [];
    return m[1]
      .split(",")
      .map((v) => Number(v.trim()))
      .filter(Number.isFinite);
  };

  return {
    station: text(/config1\.station\s*=\s*"([^"]+)"/),
    absoluteHeightM: num(/水位海拔高\s*([\d.]+)\s*m/),
    currentLevelM: num(/loadLiquidFillGauge\(\s*"fillgauge2"\s*,\s*"([\d.]+)"/),
    leftBankM: num(/LEFTHEIGHT\s*=\s*"([\d.]+)"/),
    rightBankM: num(/RIGHTHEIGHT\s*=\s*"([\d.]+)"/),
    redAlertM: num(/redAlertLevel\s*=\s*"([\d.]+)"/),
    yellowAlertM: num(/yellowAlerLevel\s*=\s*"([\d.]+)"/),
    noAlertM: num(/noAlertLevel\s*=\s*"([\d.]+)"/),
    stopgoM: num(/r_stopgo_m\s*=\s*"([\d.]+)"/),
    timeRange: text(/aHighChartsTime\s*=\s*"([^"]+)"/),
    waterSeries: series("yData"),
    absHeightSeries: series("ABS_HEIGHTData"),
    rainSeries: series("yRainData"),
  };
}

export async function getWaterStationChart(no = TARGET_STATION_NO) {
  const url = `${WATER_CHART_BASE}?no=${encodeURIComponent(no)}`;
  const html = await fetchText(url, { headers: { Referer: WATER_URL } }, 60_000);
  const data = parseWaterChart(html);
  // The page renders a maintenance notice (no chart data) for unknown ids.
  const found = data.currentLevelM != null || data.rightBankM != null;
  return {
    ...data,
    no,
    found,
    source: url,
    updatedAt: new Date().toISOString(),
  };
}

// ---- River-stage station via 桃園開放資料 (XML) -----------------------------
// One <DATA> block per station. PHOTO_PATH holds an entity-escaped <img> tag.
export function parseOpenDataStation(xml, no = TARGET_STATION_NO) {
  for (const [, block] of xml.matchAll(/<DATA>([\s\S]*?)<\/DATA>/g)) {
    const field = (name) => {
      const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
      return m ? m[1].trim() : "";
    };
    if (field("STATION_ID") !== no) continue;
    // Number("") is 0, which would read as a real level — treat blank as missing.
    const num = (name) => {
      const v = field(name) === "" ? NaN : Number(field(name));
      return Number.isFinite(v) ? v : null;
    };
    const photo = field("PHOTO_PATH")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .match(/\bsrc=["']?(https:\/\/[^\s"'>]+)/i);
    return {
      station: field("STATION"),
      observedAt: field("DATATIME"),
      levelM: num("WATERHEIGHT_M"),
      yellowAlertM: num("YellowAlertLevel"),
      redAlertM: num("RedAlertLevel"),
      imageUrl: photo ? photo[1] : "",
      lat: field("LAT"),
      lon: field("LON"),
    };
  }
  return null;
}

// Combine an open-data reading with the station's fixed survey values into the
// same shape getWaterStationChart() returns, so the 剖面圖 renders identically.
export function buildOpenDataChart(row, survey = TARGET_STATION_SURVEY) {
  if (row?.levelM == null) return null;
  return {
    station: row.station,
    absoluteHeightM: Number((survey.gaugeZeroM + row.levelM).toFixed(2)),
    currentLevelM: row.levelM,
    leftBankM: survey.leftBankM,
    rightBankM: survey.rightBankM,
    redAlertM: row.redAlertM,
    yellowAlertM: row.yellowAlertM,
    observedAt: row.observedAt,
    found: true,
    source: WATER_OPENDATA_URL,
  };
}

export async function getWaterStationOpenData(no = TARGET_STATION_NO) {
  const row = parseOpenDataStation(await fetchText(WATER_OPENDATA_URL, {}, 60_000), no);
  if (row?.levelM == null) return { found: false, source: WATER_OPENDATA_URL };
  return {
    station: row.station,
    stream: TARGET_STATION_SURVEY.stream,
    level: `${row.levelM}m`,
    bankHeight: `${TARGET_STATION_SURVEY.rightBankM}m`,
    observedAt: row.observedAt,
    // `live=1` is how winfo's own popup requests this same camera node.
    imageUrl: row.imageUrl && !row.imageUrl.includes("?") ? `${row.imageUrl}?live=1` : row.imageUrl,
    lat: row.lat,
    lon: row.lon,
    chart: buildOpenDataChart(row),
    found: true,
    source: WATER_OPENDATA_URL,
  };
}

// ---- Today's rain probability (降雨機率) ----------------------------------
// The agricultural-station逐三小時 forecast module is a static HTML table whose
// 降雨機率 row carries 12h PoP values; each cell's `headers` attribute ties it
// to a day column (PC3_D1…). We map day columns to dates, then take today's
// (Asia/Taipei) highest PoP as "今日降雨機率".
export function parseRainProbability(html, now = new Date()) {
  const dayDate = {};
  for (const m of html.matchAll(/id="PC3_(D\d+)"[^>]*>\s*(\d{2}\/\d{2})/g))
    dayDate[m[1]] = m[2];

  const pops = {};
  for (const m of html.matchAll(
    /<td[^>]*headers="PC3_Po PC3_(D\d+)[^"]*"[^>]*>([\s\S]*?)<\/td>/g,
  )) {
    const v = htmlText(m[2]).match(/(\d+)\s*%/);
    if (v) (pops[m[1]] ||= []).push(Number(v[1]));
  }

  const todayMMDD = taipeiClock(now).slice(5, 10);
  const todayDay = Object.keys(dayDate).find((d) => dayDate[d] === todayMMDD);
  const vals = todayDay ? pops[todayDay] || [] : [];
  return {
    date: todayMMDD,
    probabilityPercent: vals.length ? Math.max(...vals) : null,
  };
}

// Every 降雨機率 cell of the same module as an absolute time slot, so the page can
// evaluate "未來 N 小時" against its own clock however old the prefetch is.
export function parseRainSlots(html, now = new Date()) {
  const dayDate = {};
  for (const m of html.matchAll(/id="PC3_(D\d+)"[^>]*>\s*(\d{2}\/\d{2})/g))
    dayDate[m[1]] = m[2];

  // The page prints MM/DD only; pick the year that lands closest to now.
  const startOf = (day, hour) => {
    if (!dayDate[day]) return NaN;
    const [mm, dd] = dayDate[day].split("/");
    const year = now.getUTCFullYear();
    return [year - 1, year, year + 1]
      .map((y) => Date.parse(`${y}-${mm}-${dd}T${hour}:00:00+08:00`))
      .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0];
  };

  const slots = [];
  for (const m of html.matchAll(
    /<td[^>]*headers="PC3_Po PC3_D\d+ PC3_(D\d+)H(\d{2})[^"]*"[^>]*>([\s\S]*?)<\/td>/g,
  )) {
    const start = startOf(m[1], m[2]);
    const pop = htmlText(m[3]).match(/(\d+)\s*%/);
    if (Number.isFinite(start)) slots.push({ start, pop: pop ? Number(pop[1]) : null });
  }
  slots.sort((a, b) => a.start - b.start);
  // A slot runs until the next one begins (the first is cut short by the current
  // hour); the last is a regular 3-hour slot.
  return slots
    .map((slot, i) => ({
      start: new Date(slot.start).toISOString(),
      end: new Date(slots[i + 1]?.start ?? slot.start + 3 * 3600_000).toISOString(),
      pop: slot.pop,
    }))
    .filter((slot) => slot.pop != null);
}

export async function getTodayRainProbability(pid = TARGET_PID, now = new Date()) {
  const url = `${CWA_AGRIM_3HR_BASE}${pid}_3hr_PC.html`;
  const html = await fetchText(url, {}, 30_000);
  return {
    pid,
    ...parseRainProbability(html, now),
    slots: parseRainSlots(html, now),
    source: url,
    updatedAt: new Date().toISOString(),
  };
}

// ---- 警特報 (warnings in force for 中壢區) ---------------------------------
const RAIN_LEVELS = { 1: "大雨特報", 2: "豪雨特報", 3: "大豪雨特報", 4: "超大豪雨特報" };
const WIND_LEVELS = { 1: "黃色燈號", 2: "橙色燈號", 3: "紅色燈號" };

// "2026/12/29 22:24" or winfo's "2026/6/18 下午 06:50:00" (Asia/Taipei) → ISO, or null.
export function parseTaipeiTime(label = "") {
  const m = String(label).match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s+(上午|下午)?\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const [y, mo, d, , h, mi] = m.slice(1).map(Number);
  const hour = m[4] ? (h % 12) + (m[4] === "下午" ? 12 : 0) : h;
  return new Date(Date.UTC(y, mo - 1, d, hour - 8, mi)).toISOString();
}

// `severe` marks what turns the dashboard to its highest alert: 豪雨 or above,
// 大雷雨, any 陸上強風 signal, and any typhoon warning still in force. Everything
// else in force for the township is listed; of those, only 大雨特報 changes the
// background (to red, see docs/alert.js).
export function parseWarnings(contentScript, townScript) {
  const active = readScriptVar(contentScript, "WarnAll");
  const towns = readScriptVar(townScript, "WarnTown");
  // Missing data must surface as a failure, never as "no warnings".
  if (!active || !towns?.[TARGET_TOWN.id]) throw new Error("CWA warning data has changed format");
  const content = readScriptVar(contentScript, "WarnContent");
  const items = [];
  const detail = (id) => {
    const info = content?.[id]?.C || {};
    return {
      title: htmlText(info.title || ""),
      issuedAt: parseTaipeiTime(info.issued),
      validTo: parseTaipeiTime(info.validto),
    };
  };

  for (const code of towns[TARGET_TOWN.id]) {
    const [id, level] = code.split("-");
    // Typhoon warnings are handled below, from the nationwide list.
    if (id === "W21") continue;
    const { title, issuedAt, validTo } = detail(id);
    const name =
      id === "W26" ? RAIN_LEVELS[level] || title
      : id === "W25" ? `${title || "陸上強風特報"}${WIND_LEVELS[level] ? `（${WIND_LEVELS[level]}）` : ""}`
      : title || code;
    const severe = id === "W25" || (id === "W26" && Number(level) >= 2);
    items.push({ code, name, area: TARGET_TOWN.name, severe, issuedAt, validTo });
  }

  if (active.includes("TY_WARN")) {
    const { title, issuedAt, validTo } = detail("TY_WARN");
    // The final bulletin (解除颱風警報) is still listed for a while.
    if (!title.includes("解除"))
      items.push({ code: "TY_WARN", name: title || "颱風警報", area: "臺灣", severe: true, issuedAt, validTo });
  }

  const coversTown = (entry) =>
    Object.values(entry?.WarnArea || {}).some(
      (a) => String(a.County).includes(TARGET_COUNTY) && String(a.Town).includes(TARGET_TOWN.name),
    );
  for (const [code, name, list] of [
    ["TY_WIND", "颱風強風告警", readScriptVar(contentScript, "WarnContent_TyWind")],
    ["W33", "大雷雨即時訊息", readScriptVar(contentScript, "WarnContent_W33")],
  ]) {
    const entry = Object.values(list || {}).find(coversTown);
    if (entry)
      items.push({
        code, name, area: TARGET_TOWN.name, severe: true,
        issuedAt: parseTaipeiTime(entry.Issued), validTo: null,
      });
  }
  return items;
}

export async function getWarnings() {
  const [content, town] = await Promise.all([
    fetchText(CWA_WARN_CONTENT_URL),
    fetchText(CWA_WARN_TOWN_URL),
  ]);
  return {
    items: parseWarnings(content, town),
    checkedAt: new Date().toISOString(),
    source: CWA_WARN_CONTENT_URL,
  };
}

// ---- 台電負載與備轉容量 ------------------------------------------------
// Values may be strings, numbers, blank or "-": blank and "-" mean missing, never 0.
function powerValue(value) {
  if (value == null) return null;
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === "" || raw === "-") return null;
  const number = Number(raw);
  return Number.isFinite(number) ? number : null;
}

// "115.12.30(三)12:00" — 民國年 in Asia/Taipei (+08:00).
export function parsePowerTime(label) {
  const match = String(label ?? "").match(/(\d{2,3})\.(\d{1,2})\.(\d{1,2})(?:\([^)]*\))?\s*(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const westernYear = year < 1000 ? year + 1911 : year;
  const ms = Date.UTC(westernYear, month - 1, day, hour - 8, minute);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// Records are separate objects; find each field by its own name, never by index.
export function parsePower(json) {
  const payload = typeof json === "string" ? JSON.parse(json) : json;
  const records = Array.isArray(payload) ? payload : payload?.records;
  if (!Array.isArray(records)) throw new Error("台電資料格式改變");
  const field = (name) => {
    for (const record of records) {
      if (record && typeof record === "object" && Object.hasOwn(record, name)) return record[name];
    }
    return undefined;
  };

  const load = powerValue(field("curr_load"));
  const usagePercent = powerValue(field("curr_util_rate"));
  const publishedAt = parsePowerTime(field("publish_time"));
  if (load == null || usagePercent == null || !publishedAt)
    throw new Error("台電資料缺少必要欄位");

  return {
    load,
    usagePercent,
    peakLoad: powerValue(field("fore_peak_dema_load")),
    reserve: powerValue(field("fore_peak_resv_capacity")),
    reservePercent: powerValue(field("fore_peak_resv_rate")),
    publishedAt,
    source: POWER_URL,
  };
}

export async function getPower() {
  return parsePower(JSON.parse(await fetchText(POWER_URL, {}, 60_000)));
}

// ---- 石門水庫 --------------------------------------------------------------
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
  const dailyCapacity = powerValue(dailyRow?.capacity);
  const capacity = dailyCapacity != null && dailyCapacity > 0 ? dailyCapacity : RESERVOIR_FALLBACK.capacity;
  const dailyFullLevel = powerValue(dailyRow?.nwlmax);
  const fullLevelM = dailyFullLevel ?? RESERVOIR_FALLBACK.fullLevelM;

  const rows = [];
  for (const record of reservoirRecords(hourly)) {
    if (String(record?.reservoiridentifier) !== RESERVOIR_ID) continue;
    const time = parseReservoirTime(record.observationtime);
    if (!time) continue;
    rows.push({
      time,
      levelM: powerValue(record.waterlevel),
      storage: powerValue(record.effectivewaterstoragecapacity),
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

export async function getReservoir() {
  const [hourlyResult, dailyResult] = await Promise.allSettled([
    fetchText(RESERVOIR_HOURLY_URL, {}, 60_000).then((text) => JSON.parse(text)),
    fetchText(RESERVOIR_DAILY_URL, {}, 60_000).then((text) => JSON.parse(text)),
  ]);
  if (hourlyResult.status === "rejected") throw hourlyResult.reason;
  if (dailyResult.status === "rejected")
    console.warn(`[reservoir] daily source: ${dailyResult.reason?.message}`);
  return parseReservoir(
    hourlyResult.value,
    dailyResult.status === "fulfilled" ? dailyResult.value : null,
  );
}

// ---- 水位歷線 (accumulated water-level readings) ----------------------------
export const WATER_HISTORY_DAYS = 30;

// Add one reading to [[isoTime, metres], …]: sorted, one entry per observation
// time, limited to the retention window.
export function appendWaterHistory(history, observedAt, levelM, now = new Date()) {
  const points = new Map(history);
  const at = parseTaipeiTime(observedAt);
  if (at && Number.isFinite(levelM)) points.set(at, levelM);
  const cutoff = new Date(now - WATER_HISTORY_DAYS * 86400_000).toISOString();
  return [...points].filter(([t]) => t >= cutoff).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

export async function getRadar() {
  const script = await fetchText(CWA_RADAR_LIST_URL, {}, 30_000);
  const latest = readScriptVar(script, "RadarImg")?.Tab0?.Area1?.size1?.[0];
  if (!latest) throw new Error("CWA radar image list missing Tab0 Area1 size1");
  return {
    title: "雷達回波",
    area: "臺灣鄰近區域",
    mode: "無地形",
    imageUrl: `${CWA_RADAR_BASE_URL}${latest.img}`,
    imageFile: latest.img,
    observedAt: latest.text,
    source: CWA_RADAR_LIST_URL,
    updatedAt: new Date().toISOString(),
  };
}

// Compute today's (Asia/Taipei) high/low temperature from the 3-hourly forecast,
// folding in the current observed temperature so it reflects what already happened.
export function computeTodayHighLow(weather, now = new Date()) {
  const todayMMDD = taipeiClock(now).slice(5, 10);

  const temps = (weather.forecast || [])
    .filter((item) => item.date === todayMMDD)
    .map((item) => Number(item.temperatureC))
    .filter(Number.isFinite);

  const current = Number(weather.current?.temperatureC);
  if (Number.isFinite(current)) temps.push(current);

  if (!temps.length) return { highC: null, lowC: null };
  return { highC: Math.max(...temps), lowC: Math.min(...temps) };
}
