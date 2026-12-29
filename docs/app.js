import { activeQuakes, evaluateAlert, evaluateWater, RAIN_THRESHOLD } from "./alert.js";
import { tempColor } from "./temp-color.js";

const DATA_POLL_MS = 60_000; // re-reads the prefetched JSON, not the sources
const CODE_POLL_MS = 5 * 60_000; // looks for a newly deployed version
const IMAGE_MS = 3600_000; // how often images are fetched again
const TICK_MS = 15_000;
const STALE_MS = 3 * 3600_000; // past the red-alert horizon the data cannot be trusted
const QUAKE_LATE_MS = 30 * 60_000; // several of the 5-minute checks missed
const TREND_DAYS = 7;
const TREND_GAP_MS = 24 * 3600_000; // no line across longer outages

// Fixed-name "latest" files, loaded straight from 氣象署 as plain images so they
// stay current however old the prefetch is.
const SATELLITE_URL = "https://www.cwa.gov.tw/Data/satellite/TWI_IR1_CR_800/TWI_IR1_CR_800.jpg";
const RADAR_URL = "https://www.cwa.gov.tw/Data/radar/CV1_TW_1000.png";

const $ = (id) => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const isNum = (v) => v != null && v !== "" && Number.isFinite(Number(v));
const withUnit = (v, unit) => (isNum(v) ? `${Number(v)}${unit}` : "--");

const taipei = (options) => new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hourCycle: "h23", ...options });
const fmtTime = taipei({ hour: "2-digit", minute: "2-digit" });
const fmtDate = taipei({ year: "numeric", month: "long", day: "numeric", weekday: "short" });
const fmtDay = taipei({ month: "numeric", day: "numeric" });

function ago(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} 分鐘前`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} 小時前` : `${Math.floor(hours / 24)} 天前`;
}

let data = null;
let history = [];
let quakes = null;
let loadError = "";

// ---- Alert ----------------------------------------------------------------
// ?alert=yellow|red|severe|unknown|normal|water-yellow|water-red|quake shows a level on demand, to check how
// it looks on the TV. It is always labelled as a preview.
const PREVIEW = new URLSearchParams(location.search).get("alert");
const waterAt = (state, level) => ({ state, level, yellow: 2.38, red: 2.88 });
const PREVIEWS = {
  "water-yellow": { level: "yellow", rainLevel: "normal", warnings: [], rain3h: 20, rain5h: 30, water: waterAt("yellow", 2.45) },
  "water-red": { level: "red", rainLevel: "normal", warnings: [], rain3h: 20, rain5h: 30, water: waterAt("red", 2.95) },
  normal: { level: "normal", rainLevel: "normal", warnings: [], rain3h: 20, rain5h: 30 },
  yellow: { level: "yellow", rainLevel: "yellow", warnings: [], rain3h: 60, rain5h: 90 },
  red: { level: "red", rainLevel: "red", warnings: [], rain3h: 90, rain5h: 90 },
  severe: {
    level: "severe", rainLevel: "red", rain3h: 90, rain5h: 90,
    warnings: [{ name: "豪雨特報", area: "中壢區", severe: true, validTo: new Date(Date.now() + 6 * 3600_000).toISOString() }],
  },
  unknown: { level: "unknown", rainLevel: "unknown", warnings: [], rain3h: null, rain5h: null },
};
// A real report picture with invented 桃園市 intensities.
const PREVIEW_QUAKE = {
  id: "preview",
  title: "預覽用地震報告",
  scope: "中壢震度",
  level: "3級",
  intensity: "3級",
  countyIntensity: "4級",
  originAt: new Date().toISOString(),
  until: new Date(Date.now() + 2 * 3600_000).toISOString(),
  magnitude: "4.1",
  depthKm: "14.9",
  location: "花蓮縣近海",
  imageUrl: "https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png",
};

function rainText({ rainLevel, rain3h, rain5h }) {
  if (rainLevel === "red") return `3 小時內降雨機率 ${rain3h}%`;
  if (rainLevel === "yellow") return `5 小時內降雨機率 ${rain5h}%`;
  if (rainLevel === "normal") return `未來 5 小時降雨機率最高 ${rain5h}%`;
  return "降雨預報資料不足，無法判斷";
}

const WATER_NAMES = { red: "紅色警戒", yellow: "黃色警戒" };

// Empty while the stream is normal: the water card already shows the reading.
function waterText(water) {
  if (WATER_NAMES[water?.state])
    return `水位 ${water.level.toFixed(2)} m 達${WATER_NAMES[water.state]}`;
  return water?.state === "unknown" ? "水位資料不足，無法判斷" : "";
}

const validity = (w) => (w.validTo ? `至 ${fmtDay.format(new Date(w.validTo))} ${fmtTime.format(new Date(w.validTo))}` : "");

function renderAlert(now) {
  const shown = activeQuakes(PREVIEW === "quake" ? { items: [PREVIEW_QUAKE] } : quakes, closedQuakes, now);
  renderQuake(shown);
  const alert = PREVIEWS[PREVIEW] || evaluateAlert(data, now, shown);
  const severe = alert.warnings.filter((w) => w.severe);
  const others = alert.warnings.filter((w) => !w.severe).map((w) => w.name);
  document.body.dataset.level = alert.level;

  let title;
  let detail;
  if (alert.level === "severe") {
    // Several at once: names only, so the bar stays on one line.
    const several = severe.length > 1;
    title = severe.map((w) => (several ? w.name.replace(/（.*?）/g, "") : w.name)).join("・");
    detail = [several ? "" : [severe[0].area, validity(severe[0])].filter(Boolean).join("，"), waterText(alert.water), rainText(alert), ...others];
  } else {
    // Name whatever put the dashboard at this level.
    const causes = [];
    if (alert.water?.state === alert.level && WATER_NAMES[alert.level]) causes.push(`溪水位${WATER_NAMES[alert.level]}`);
    if (alert.rainLevel === alert.level)
      causes.push({ red: "即將降雨", yellow: "降雨注意", normal: "目前無警示", unknown: "無法判斷警示" }[alert.level]);
    title = causes.join("・");
    detail = [waterText(alert.water), rainText(alert), ...others];
  }
  detail = detail.filter(Boolean).join("　");
  text("alertTitle", PREVIEWS[PREVIEW] || shown[0] === PREVIEW_QUAKE ? `【預覽】${title}` : title);
  text("alertDetail", detail);
  $("alertTitle").classList.toggle("several", severe.length > 1);

  text("rain3h", withUnit(alert.rain3h, "%"));
  text("rain5h", withUnit(alert.rain5h, "%"));
  $("rain3Tile").classList.toggle("over", alert.rain3h > RAIN_THRESHOLD);
  $("rain5Tile").classList.toggle("over", alert.rain3h > RAIN_THRESHOLD);
  $("rain5Tile").classList.toggle("near", alert.rainLevel === "yellow");
}

// ---- Earthquake pop-up ----------------------------------------------------
// Closing it ends the alert on this screen, background included. Remembered
// across reloads, so an update of the page does not bring it back.
const CLOSED_KEY = "closedQuakes";
let closedQuakes = [];
try {
  closedQuakes = JSON.parse(localStorage.getItem(CLOSED_KEY)) || [];
} catch { /* storage unavailable: remembered until the next reload */ }

let shownQuakes = [];

function closeQuake() {
  closedQuakes = [...closedQuakes, ...shownQuakes.map((q) => q.id)].slice(-50);
  try {
    // The preview must open again next time.
    localStorage.setItem(CLOSED_KEY, JSON.stringify(closedQuakes.filter((id) => id !== PREVIEW_QUAKE.id)));
  } catch { /* as above */ }
  tick();
}

// Loads a report picture once; a failed one again after a minute, as the picture
// can appear later than the report.
let quakeImage = { url: null, failedAt: NaN };

function showQuakeImage(url) {
  const img = $("quakeImage");
  const show = (ok) => { img.hidden = !ok; $("quakeFallback").hidden = ok; };
  if (!url) return show(false);
  if (quakeImage.url === url && !(Date.now() - quakeImage.failedAt >= 60_000)) return;
  if (quakeImage.url !== url) show(true);
  quakeImage = { url, failedAt: NaN };
  img.onload = () => show(true);
  img.onerror = () => {
    quakeImage.failedAt = Date.now();
    show(false);
  };
  img.src = `${url}?t=${Date.now()}`;
}

function renderQuake(shown) {
  shownQuakes = shown;
  const box = $("quake");
  const wasHidden = box.hidden;
  box.hidden = !shown.length;
  if (!shown.length) return;

  const [quake] = shown;
  const at = new Date(quake.originAt);
  const until = new Date(quake.until);
  text("quakeTitle", quake.title);
  text("quakeScope", quake.scope);
  text("quakeLevel", quake.level);
  text("quakeStation", quake.intensity || "報告未列出");
  text("quakeCounty", quake.countyIntensity || "--");
  text("quakeTime", `${fmtDay.format(at)} ${fmtTime.format(at)}`);
  text("quakeMagnitude", quake.magnitude);
  text("quakeDepth", quake.depthKm ? `${quake.depthKm} 公里` : "--");
  text("quakeLocation", quake.location || "--");
  text("quakeMore", shown.length > 1 ? `2 小時內另有 ${shown.length - 1} 起達警報標準的地震` : "");
  text("quakeUntil", `${fmtTime.format(until)} 自動關閉`);

  showQuakeImage(quake.imageUrl);
  if (wasHidden) $("quakeClose").focus(); // Enter closes it; Escape always does
}

$("quakeClose").addEventListener("click", closeQuake);
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("quake").hidden) closeQuake();
});

// ---- Clock and data age ---------------------------------------------------
function renderStatus(now) {
  text("clockTime", fmtTime.format(now));
  text("clockDate", fmtDate.format(now));

  const el = $("status");
  if (!data) {
    el.textContent = loadError || "載入中…";
    el.classList.toggle("stale", Boolean(loadError));
    return;
  }
  // Warnings carry their own time: a failed fetch keeps the previous list.
  const times = [Date.parse(data.generatedAt), Date.parse(data.warnings?.checkedAt)].filter(Number.isFinite);
  const age = now - Math.min(...times);
  const stale = !times.length || age > STALE_MS || !data.warnings;
  const quakeLate = !(now - Date.parse(quakes?.checkedAt) < QUAKE_LATE_MS);
  el.classList.toggle("stale", stale || quakeLate);
  el.textContent = `${stale ? "資料過舊，警示可能漏報・" : quakeLate ? "地震偵測中斷・" : ""}更新於 ${times.length ? ago(age) : "--"}`;
}

// ---- Weather --------------------------------------------------------------
function renderTemp(id, celsius) {
  text(id, withUnit(celsius, "°"));
  $(id).style.color = isNum(celsius) ? tempColor(Number(celsius)) : "";
}

function renderWeather(weather) {
  const current = weather?.current || {};
  const today = weather?.today || {};
  renderTemp("todayLow", today.lowC);
  renderTemp("todayHigh", today.highC);
  renderTemp("currentTemp", current.temperatureC);
  text("todayPop", withUnit(today.rainProbabilityPercent, "%"));
  renderTemp("currentAt", current.apparentTemperatureC);
  text("currentRh", withUnit(current.humidityPercent, "%"));
  text("currentRain", withUnit(current.hourlyRainMm, " mm"));
  text("weatherObserved", weather?.observedAt ? `觀測 ${weather.observedAt}` : "無資料");
}

// True when an image is due: its version changed (by default: a new hour has
// begun), or it is not showing.
function imageDue(img, version = String(Math.floor(Date.now() / IMAGE_MS))) {
  if (img.dataset.version === version && img.naturalWidth) return false;
  img.dataset.version = version;
  return true;
}

function renderImagery() {
  const bust = Date.now();
  const load = (img, src, fallback) => {
    if (!imageDue(img)) return;
    img.onerror = fallback ? () => { img.onerror = null; img.src = fallback; } : null;
    img.src = src;
  };
  load($("satelliteImage"), `${SATELLITE_URL}?t=${bust}`);
  load($("radarImage"), `${RADAR_URL}?t=${bust}`, `./data/radar.png?t=${bust}`);
}

// ---- Water ----------------------------------------------------------------
const WATER_LATE_MS = 2 * 3600_000; // more than one hourly refresh missed

function renderWaterAge(water, now) {
  const at = Date.parse(water?.observedAtIso);
  const late = now - at > WATER_LATE_MS;
  $("waterObserved").classList.toggle("late", late);
  text("waterObserved", Number.isFinite(at)
    ? `觀測 ${fmtDay.format(at)} ${fmtTime.format(at)}${late ? `（${ago(now - at)}）` : ""}`
    : water?.observedAt ? `觀測 ${water.observedAt}` : "無觀測時間");
}

function renderWater(water) {
  const chart = water?.chart;
  const { state, level, yellow, red } = evaluateWater(water);
  const found = Number.isFinite(level);

  text("waterStation", water?.station || "新街橋");
  text("waterLevel", found ? level.toFixed(2) : "--");

  $("waterBadge").dataset.state = state;
  text("waterBadge", { unknown: found ? "無法判斷警戒" : "無水位資料", normal: "低於警戒", ...WATER_NAMES }[state]);
  text("waterMargin", state === "normal" ? `距黃色警戒 ${(yellow - level).toFixed(2)} m`
    : state === "yellow" ? `距紅色警戒 ${(red - level).toFixed(2)} m`
    : state === "red" ? `超過紅色警戒 ${(level - red).toFixed(2)} m` : "");

  $("waterChart").innerHTML = chart?.currentLevelM != null
    ? waterChartSvg(chart)
    : `<p class="empty">水位剖面資料暫時無法取得</p>`;

  renderCamera(water);
}

// The still saved with the hourly run. If there is none (the camera was out of the
// server's reach, or on GitHub Pages), the browser loads the camera itself, hourly.
function renderCamera(water) {
  const img = $("waterShot");
  const show = (ok, label = "") => {
    img.hidden = !ok;
    $("waterShotFallback").hidden = ok;
    text("waterShotTime", label);
  };
  if (!water?.imageUrl) return show(false);
  if (!imageDue(img, water.snapshotAt ?? undefined)) return;

  const loadDirect = () => {
    img.onload = () => show(true);
    img.onerror = () => show(false);
    img.src = `${water.imageUrl}${water.imageUrl.includes("?") ? "&" : "?"}t=${Date.now()}`;
  };
  if (!water.snapshotAt) return loadDirect();
  const at = new Date(water.snapshotAt);
  img.onload = () => show(true, `截圖 ${fmtDay.format(at)} ${fmtTime.format(at)}`);
  img.onerror = loadDirect;
  img.src = `./data/camera.jpg?t=${encodeURIComponent(water.snapshotAt)}`;
}

// The official-style 水位剖面圖 (cross-section): gray banks framing a channel,
// water filled to the current level, and the 黃/紅 warning lines across it.
function waterChartSvg(c) {
  const W = 600, H = 400, top = 56, bottom = 388;
  const xLO = 8, xLTI = 170, xLBI = 215, xRBI = 385, xRTI = 430, xRO = 592;
  const left = Number(c.leftBankM) || 0;
  const right = Number(c.rightBankM) || 0;
  const level = Number(c.currentLevelM) || 0;
  const scaleMax = Math.max(left, right, c.redAlertM || 0, c.yellowAlertM || 0, level) || 1;

  const yOf = (v) => bottom - (v / scaleMax) * (bottom - top);
  const [yL, yR, yW] = [yOf(left), yOf(right), yOf(level)];
  // x on the sloped inner wall at height y.
  const wallL = (y) => xLBI + (xLTI - xLBI) * ((bottom - y) / (bottom - yL || 1));
  const wallR = (y) => xRBI + (xRTI - xRBI) * ((bottom - y) / (bottom - yR || 1));
  const m = (v) => `${Number(v)} m`;

  // Labels sit on opposite sides, so close-together lines never collide.
  const warn = (v, cls, name, x, anchor) => (isNum(v)
    ? `<line class="wc-${cls}" x1="${xLO}" x2="${xRO}" y1="${yOf(v)}" y2="${yOf(v)}" />
       <text class="wc-label" x="${x}" y="${yOf(v) + 27}" text-anchor="${anchor}">${name} ${m(v)}</text>`
    : "");

  return `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="新街橋水位剖面圖，目前水位 ${m(level)}">
      <text class="wc-abs" x="${W / 2}" y="30" text-anchor="middle">水位海拔高 ${c.absoluteHeightM != null ? m(c.absoluteHeightM) : "--"}</text>
      <polygon class="wc-bank" points="${xLO},${bottom} ${xLO},${yL} ${xLTI},${yL} ${xLBI},${bottom}" />
      <polygon class="wc-bank" points="${xRO},${bottom} ${xRO},${yR} ${xRTI},${yR} ${xRBI},${bottom}" />
      <polygon class="wc-water" points="${xLBI},${bottom} ${wallL(yW)},${yW} ${wallR(yW)},${yW} ${xRBI},${bottom}" />
      <line class="wc-base" x1="${xLBI}" x2="${xRBI}" y1="${bottom}" y2="${bottom}" />
      ${warn(c.redAlertM, "red", "紅", xRO - 10, "end")}
      ${warn(c.yellowAlertM, "yellow", "黃", xLO + 10, "start")}
      <text class="wc-label" x="${xLO + 10}" y="${yL + 28}">左岸 ${m(left)}</text>
      <text class="wc-label" x="${xRO - 10}" y="${yR + 28}" text-anchor="end">右岸 ${m(right)}</text>
      <text class="wc-level" x="${W / 2}" y="${yW - 12}" text-anchor="middle">${m(level)}</text>
    </svg>`;
}

// ---- 累積水位圖 (accumulated readings over time) ---------------------------
function renderTrend(now) {
  const points = history
    .map(([t, v]) => [Date.parse(t), Number(v)])
    .filter(([t, v]) => Number.isFinite(v) && t > now - TREND_DAYS * 86400_000 && t <= now);
  if (points.length < 2) {
    text("trendRange", "");
    text("trendStats", "");
    $("trendChart").innerHTML = `<p class="empty">水位紀錄累積中</p>`;
    return;
  }

  const { yellowAlertM: yellow, redAlertM: red } = data?.water?.chart || {};
  const values = points.map(([, v]) => v);
  const [last, max] = [values.at(-1), Math.max(...values)];
  const from = points[0][0];
  // The reading closest to 24 h before the latest one, if there is one near enough.
  const target = points.at(-1)[0] - 86400_000;
  const dayAgo = points
    .filter(([t]) => Math.abs(t - target) < 6 * 3600_000)
    .sort((a, b) => Math.abs(a[0] - target) - Math.abs(b[0] - target))[0];

  text("trendRange", `近 ${Math.max(1, Math.round((now - from) / 86400_000))} 日`);
  text("trendStats", `期間最高 ${max.toFixed(2)} m` + (dayAgo
    ? `・較 1 日前 ${last >= dayAgo[1] ? "+" : "−"}${Math.abs(last - dayAgo[1]).toFixed(2)} m` : ""));

  // Zero-based and always including the warning lines, so a few centimetres of
  // change is never drawn as if the stream were about to flood.
  const W = 880, H = 320, L = 52, R = 868, T = 14, B = 278;
  const yMax = Math.max(max, red || 0, yellow || 0) * 1.08 || 1;
  const x = (t) => L + ((t - from) / (now - from)) * (R - L);
  const y = (v) => B - (v / yMax) * (B - T);

  const runs = [];
  for (const p of points) {
    const run = runs.at(-1);
    if (run && p[0] - run.at(-1)[0] <= TREND_GAP_MS) run.push(p);
    else runs.push([p]);
  }
  const line = (run) => run.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

  let grid = "";
  for (let v = 0; v <= yMax; v += 1)
    grid += `<line class="tc-grid" x1="${L}" x2="${R}" y1="${y(v)}" y2="${y(v)}" />
      <text class="tc-tick" x="${L - 10}" y="${y(v) + 7}" text-anchor="end">${v}</text>`;
  // Day ticks at Taipei midnight (UTC+8).
  for (let t = Math.ceil((from + 8 * 3600_000) / 86400_000) * 86400_000 - 8 * 3600_000; t < now; t += 86400_000) {
    const nearEdge = x(t) > R - 24 || x(t) < L + 24;
    grid += `<line class="tc-day" x1="${x(t)}" x2="${x(t)}" y1="${B}" y2="${B + 8}" />` +
      (nearEdge ? "" : `<text class="tc-tick" x="${x(t)}" y="${B + 32}" text-anchor="middle">${fmtDay.format(new Date(t))}</text>`);
  }
  const warn = (v, cls, name) => (isNum(v)
    ? `<line class="wc-${cls}" x1="${L}" x2="${R}" y1="${y(v)}" y2="${y(v)}" />
       <text class="tc-warn" x="${L + 8}" y="${y(v) + 24}">${name} ${v} m</text>` : "");
  const [endX, endY] = [x(points.at(-1)[0]), y(last)];

  $("trendChart").innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="新街橋累積水位圖，最新 ${last} 公尺，期間最高 ${max} 公尺">
      ${grid}
      ${warn(red, "red", "紅色警戒")}
      ${warn(yellow, "yellow", "黃色警戒")}
      ${runs.map((run) => `<polygon class="tc-area" points="${x(run[0][0])},${B} ${line(run)} ${x(run.at(-1)[0])},${B}" />
        <polyline class="tc-line" points="${line(run)}" />`).join("")}
      <circle class="tc-dot" cx="${endX}" cy="${endY}" r="6" />
      <text class="tc-last" x="${Math.min(endX, R)}" y="${endY - 16}" text-anchor="end">${last.toFixed(2)} m</text>
    </svg>`;
}

// ---- Loop -----------------------------------------------------------------
async function getJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url} ${response.status}`);
  return response.json();
}

// The clock, data age and alert are re-evaluated between fetches: forecast slots
// and warnings expire by themselves.
function tick() {
  const now = Date.now();
  renderStatus(now);
  renderAlert(now);
  renderWaterAge(data?.water, now);
}

async function load() {
  // On its own: an earthquake must show even if the other data fails.
  quakes = await getJson("./data/quakes.json").catch(() => quakes);
  try {
    data = await getJson("./data/summary.json");
    history = await getJson("./data/water-history.json").catch(() => history);
    renderWeather(data.weather);
    renderWater(data.water);
    renderTrend(Date.now());
  } catch (error) {
    // Keep showing the last data; its age is on screen.
    loadError = "資料載入失敗，自動重試中";
    console.error(error);
  }
  renderImagery();
  tick();
}

// ---- Self-update -----------------------------------------------------------
// The TV page is never reloaded by hand, so it reloads itself once a new version
// is deployed. index.html is left out: the CDN may inject per-request markup
// there, which would look like an endless stream of updates.
const CODE_FILES = ["./app.js", "./alert.js", "./temp-color.js", "./styles.css"];
let runningCode = null;

async function readCode(cache) {
  const files = await Promise.all(CODE_FILES.map(async (file) => {
    const response = await fetch(file, { cache });
    if (!response.ok) throw new Error(`${file} ${response.status}`);
    return response.text();
  }));
  return files.join("\n");
}

async function reloadIfUpdated() {
  try {
    runningCode ??= await readCode("force-cache"); // the copy this page was loaded from
    const latest = await readCode("reload"); // from the server, and into the cache
    // Every file was just served, so the site is up and a reload is safe.
    if (latest !== runningCode) location.reload();
  } catch (error) {
    console.warn(`Update check failed, will retry: ${error.message}`);
  }
}

load();
reloadIfUpdated();
setInterval(load, DATA_POLL_MS);
setInterval(reloadIfUpdated, CODE_POLL_MS);
window.dashboardStarted = true; // stops the recovery timer in index.html
setInterval(tick, TICK_MS);
