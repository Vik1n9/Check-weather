import { activeQuakes, evaluateAlert, evaluatePower, evaluateWater, isHeavyRain, POWER_NAMES, quakeMoreText, FORECAST_LATE_MS, RAIN_THRESHOLD, WATER_NAMES } from "./alert.js";
import { ALARM_NOTICE_MS, currentAlarms, NOTICE_MS, noticeContent, noticeSlot, trackAlarms } from "./notice.js";
import { tempColor } from "./temp-color.js";
import { powerColor, reservoirColor } from "./gauge-color.js";
import { refreshReservoir, storedReservoir } from "./reservoir.js";

const DATA_POLL_MS = 60_000; // re-reads the prefetched JSON, not the sources
const CODE_POLL_MS = 5 * 60_000; // looks for a newly deployed version
const IMAGE_MS = 3600_000; // how often the station photo is fetched again
const IMAGERY_MS = 10 * 60_000; // the same for satellite and radar, straight from 氣象署
const IMAGERY_LATE_MS = 30 * 60_000; // an older picture that cannot be replaced is marked
const TICK_MS = 15_000;
const STALE_MS = 3 * 3600_000; // past the red-alert horizon the data cannot be trusted
const QUAKE_LATE_MS = 30 * 60_000; // several of the 5-minute checks missed
const POWER_LATE_MS = 1 * 3600_000; // more than five 10-minute updates missed
const WARNINGS_LATE_MS = 40 * 60_000; // more than three 10-minute checks missed
const WEATHER_LATE_MS = 3 * 3600_000; // more than one hourly reading missed
const RESERVOIR_LATE_MS = 12 * 3600_000;

// Fixed-name "latest" files, loaded straight from 氣象署 as plain images so they
// stay current however old the prefetch is.
const SATELLITE_URL = "https://www.cwa.gov.tw/Data/satellite/TWI_IR1_CR_800/TWI_IR1_CR_800.jpg";
const RADAR_URL = "https://www.cwa.gov.tw/Data/radar/CV1_TW_1000.png";

// While a deployment spreads, this file can arrive with the older index.html, which
// lacks the newest elements. The self-update below cannot see that, so reload until
// both match; only while the site answers, as an outage must not replace the page.
const HTML_RETRY_MS = 10_000;
let htmlRetry = null;
function reloadForHtml() {
  htmlRetry ??= setInterval(async () => {
    const page = await fetch(location.href, { cache: "no-store" }).catch(() => null);
    if (page?.ok) location.reload();
  }, HTML_RETRY_MS);
}

const $ = (id) => {
  const element = document.getElementById(id);
  if (element) return element;
  reloadForHtml();
  throw new Error(`index.html has no #${id}`);
};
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
let quakes = null;
let loadError = "";
let loaded = false; // the tape waits for the first load so it never flashes a placeholder

// ---- Alert ----------------------------------------------------------------
function rainText({ rainLevel, forecastLate, rain3h, rain5h }) {
  const old = forecastLate ? "（預報未更新）" : "";
  if (rainLevel === "red") return `3 小時內降雨機率 ${rain3h}%${old}`;
  if (rainLevel === "yellow") return `5 小時內降雨機率 ${rain5h}%${old}`;
  if (rainLevel === "normal") return `未來 5 小時降雨機率最高 ${rain5h}%`;
  return forecastLate ? "降雨預報停止更新，無法判斷" : "降雨預報資料不足，無法判斷";
}

const POWER_STATE_NAMES = {
  normal: "供電充裕",
  yellow: "供電吃緊",
  orange: "供電警戒",
  red: "限電警戒",
  black: "限電準備",
  unknown: "資料不足",
};

// Empty while the stream is normal: the water card already shows the reading.
function waterText(water) {
  if (WATER_NAMES[water?.state])
    return `水位 ${water.level.toFixed(2)} m 達${WATER_NAMES[water.state]}`;
  return water?.state === "unknown" ? "水位資料不足，無法判斷" : "";
}

const plainNumber = (value, digits = 1) => {
  const text = Number(value).toFixed(digits);
  return digits > 0 ? text.replace(/\.?0+$/, "") : text;
};

// Shown for yellow/orange (rate) and red/black (reserve capacity) at every level.
function powerText(power) {
  const state = power?.state;
  if (state === "yellow" || state === "orange")
    return isNum(power.reservePercent)
      ? `今日尖峰備轉容量率 ${plainNumber(power.reservePercent, 1)}%`
      : "今日尖峰備轉容量率 --";
  if (state === "red" || state === "black")
    return isNum(power.reserve)
      ? `今日尖峰備轉容量 ${plainNumber(power.reserve, 1)} 萬瓩`
      : "今日尖峰備轉容量 --";
  return "";
}

const validity = (w) => (w.validTo ? `至 ${fmtDay.format(new Date(w.validTo))} ${fmtTime.format(new Date(w.validTo))}` : "");
const warningDetail = (w) => [w.area, validity(w)].filter(Boolean).join("，");

function renderAlert(now) {
  const shown = activeQuakes(quakes, closedQuakes, now);
  renderQuake(shown);
  const alert = evaluateAlert(data, now, shown);
  const severe = alert.warnings.filter((w) => w.severe);
  const heavyRain = alert.level === "red" ? alert.warnings.find(isHeavyRain) : null;
  const others = alert.warnings.filter((w) => !w.severe && w !== heavyRain).map((w) => w.name);
  const backupNote = alert.warnings.some((w) => w.backup) ? "特報為備援資料" : "";
  document.body.dataset.level = alert.level;

  const powerState = alert.power?.state;
  const powerLevel =
    powerState === "red" || powerState === "black" ? "red"
    : powerState === "yellow" || powerState === "orange" ? "yellow"
    : null;
  const powerCause = POWER_NAMES[powerState] && powerLevel === alert.level ? POWER_NAMES[powerState] : "";

  let title;
  let detail;
  if (alert.level === "severe") {
    // Several at once: names only, so the bar stays on one line.
    const several = severe.length > 1;
    title = severe.map((w) => (several ? w.name.replace(/（.*?）/g, "") : w.name)).join("・");
    detail = [several ? "" : warningDetail(severe[0]), waterText(alert.water), rainText(alert), powerText(alert.power), ...others];
  } else {
    // Name whatever put the dashboard at this level.
    const causes = heavyRain ? [heavyRain.name] : [];
    if (alert.water?.state === alert.level && WATER_NAMES[alert.level]) causes.push(`溪水位${WATER_NAMES[alert.level]}`);
    if (alert.rainLevel === alert.level)
      causes.push({ red: "即將降雨", yellow: "降雨注意", normal: "目前無警示", unknown: "無法判斷警示" }[alert.level]);
    if (powerCause) causes.push(powerCause);
    title = causes.join("・");
    detail = [heavyRain && warningDetail(heavyRain), waterText(alert.water), rainText(alert), powerText(alert.power), ...others];
  }
  // Last, so that a full line cuts off this note and not a reading.
  detail = [...detail, backupNote].filter(Boolean).join("　");
  text("alertTitle", title);
  text("alertDetail", detail);
  $("alertTitle").classList.toggle("several", severe.length > 1);

  text("rain3h", withUnit(alert.rain3h, "%"));
  text("rain5h", withUnit(alert.rain5h, "%"));
  $("rain3Tile").classList.toggle("over", alert.rain3h >= RAIN_THRESHOLD);
  $("rain5Tile").classList.toggle("over", alert.rain3h >= RAIN_THRESHOLD);
  $("rain5Tile").classList.toggle("near", alert.rainLevel === "yellow");
  updateAlarmNotice(now, alert, shown.length > 0);
  renderNotice(now, alert, shown.length > 0);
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
    localStorage.setItem(CLOSED_KEY, JSON.stringify(closedQuakes));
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
  text("quakeStation", quake.intensity || (quake.source === "ncdr" ? "來源未提供" : "報告未列出"));
  text("quakeCounty", quake.countyIntensity || "--");
  text("quakeTime", `${fmtDay.format(at)} ${fmtTime.format(at)}`);
  text("quakeMagnitude", quake.magnitude);
  text("quakeDepth", quake.depthKm ? `${quake.depthKm} 公里` : "--");
  text("quakeLocation", quake.location || "--");
  text("quakeMore", quakeMoreText(shown));
  text("quakeUntil", `${fmtTime.format(until)} 自動關閉`);

  showQuakeImage(quake.imageUrl);
  if (wasHidden) $("quakeClose").focus(); // Enter closes it; Escape always does
}

$("quakeClose").addEventListener("click", closeQuake);

// ---- Report tape ----------------------------------------------------------
// Scheduled slots and new-alarm banners share this tape. Closed slots and alarm
// state are remembered across reloads, so an update of the page does not reopen
// a slot the viewer already closed or retrigger an alarm that is still running.
const CLOSED_NOTICE_KEY = "closedNotice";
let closedNotice = null;
try {
  closedNotice = localStorage.getItem(CLOSED_NOTICE_KEY) || null;
} catch { /* storage unavailable: remembered until the next reload */ }

const ALARM_NOTICE_KEY = "alarmNotice";
let alarmNotice = { seen: {}, until: 0 };
try {
  const stored = JSON.parse(localStorage.getItem(ALARM_NOTICE_KEY));
  if (
    stored && typeof stored === "object" && !Array.isArray(stored)
    && Number.isFinite(stored.until)
    && stored.seen && typeof stored.seen === "object" && !Array.isArray(stored.seen)
    && Object.values(stored.seen).every((entry) =>
      entry && typeof entry === "object" && Number.isFinite(entry.rank) && Number.isFinite(entry.at))
  ) alarmNotice = { seen: stored.seen, until: stored.until };
} catch { /* invalid or unavailable storage: start with no active alarm banner */ }

function saveAlarmNotice() {
  try {
    localStorage.setItem(ALARM_NOTICE_KEY, JSON.stringify(alarmNotice));
  } catch { /* storage unavailable: remembered until the next reload */ }
}

let shownNoticeId = null;
let shownAlarmNotice = false;
let noticeKey = "";
let demoSlot = null; // DEMO-ONLY
let demoSeq = 0; // DEMO-ONLY

function noticeFits(el) {
  if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) return false;
  const box = el.getBoundingClientRect();
  for (const span of el.children) {
    const rect = span.getBoundingClientRect();
    if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5
      || rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5) return false;
  }
  return true;
}

function fitNoticeText() {
  const el = $("noticeText");
  // A list breaks between its alarms, never inside one; a single sentence may break.
  const breakInside = el.children.length === 1;
  const trySize = (hundredths, wrap) => {
    el.style.whiteSpace = wrap ? "normal" : "nowrap";
    el.style.flexWrap = wrap ? "wrap" : "nowrap";
    el.classList.toggle("wrap", wrap && breakInside);
    el.style.fontSize = `${hundredths / 100}rem`;
    return noticeFits(el);
  };
  for (let h = 120; h >= 60; h -= 2) if (trySize(h, false)) return;
  for (let h = 80; h >= 24; h -= 2) if (trySize(h, true)) return;
}

function updateAlarmNotice(now, alert, quakeShown) {
  if (!loaded || data === null) return;
  const alarms = currentAlarms(alert);
  const tracked = trackAlarms(alarmNotice.seen, alarms, now);
  let until = alarmNotice.until;
  if (tracked.triggered) until = now + ALARM_NOTICE_MS;
  if (!alarms.length) until = 0;
  // The pop-up covers the tape, so the alarm keeps its full time after it closes.
  if (quakeShown && until > now) until = now + ALARM_NOTICE_MS;
  alarmNotice = { seen: tracked.seen, until };
  saveAlarmNotice();
}

function renderNotice(now, alert, quakeShown) {
  const box = $("notice");
  if (demoSlot && now >= demoSlot.until) demoSlot = null; // DEMO-ONLY
  const alarmShown = alarmNotice.until > now;
  const slot = alarmShown ? null : (demoSlot || noticeSlot(now)); // DEMO-ONLY: only "demoSlot ||"; keep noticeSlot(now)
  const hide = alarmShown ? quakeShown || !loaded
    : !slot || closedNotice === slot.id || quakeShown || !loaded;
  if (hide) {
    box.hidden = true;
    shownNoticeId = null;
    shownAlarmNotice = false;
    return;
  }

  const health = dataHealth(now);
  const content = noticeContent(alert, {
    hasWarnings: Boolean(data?.warnings) && !health.warningsLate,
    stale: health.old,
    quakeLate: health.quakeLate,
  });
  const until = alarmShown ? alarmNotice.until : slot.until;
  const wasHidden = box.hidden;
  box.hidden = false;
  box.dataset.tone = content.tone;
  shownNoticeId = alarmShown ? null : slot.id;
  shownAlarmNotice = alarmShown;
  text("noticeLabel", content.label);
  text("noticeUntil", `${fmtTime.format(until)} 自動關閉`);

  const key = `${content.tone}\n${content.label}\n${content.items.join("\n")}`;
  const changed = key !== noticeKey;
  if (changed) {
    noticeKey = key;
    const textEl = $("noticeText");
    textEl.replaceChildren(...content.items.map((item, index) => {
      const span = document.createElement("span");
      span.textContent = index < content.items.length - 1 ? `${item}・` : item;
      return span;
    }));
  }
  if (wasHidden || changed) fitNoticeText();
  if (wasHidden) $("noticeClose").focus({ preventScroll: true });
}

function closeNotice() {
  if (!shownNoticeId && !shownAlarmNotice) return;
  if (shownAlarmNotice) {
    alarmNotice = { ...alarmNotice, until: 0 };
    saveAlarmNotice();
    // Also close an overlapping scheduled slot so it does not appear right away.
    const slot = demoSlot || noticeSlot(Date.now()); // DEMO-ONLY: only "demoSlot ||"; keep noticeSlot(now)
    if (slot) {
      closedNotice = slot.id;
      try {
        localStorage.setItem(CLOSED_NOTICE_KEY, closedNotice);
      } catch { /* storage unavailable: remembered until the next reload */ }
    }
  } else {
    closedNotice = shownNoticeId;
    try {
      localStorage.setItem(CLOSED_NOTICE_KEY, closedNotice);
    } catch { /* storage unavailable: remembered until the next reload */ }
  }
  tick();
}

$("noticeClose").addEventListener("click", closeNotice);
addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!$("quake").hidden) closeQuake();
  else if (!$("notice").hidden) closeNotice();
});
addEventListener("resize", () => {
  if (!$("notice").hidden) fitNoticeText();
});

// ---- Clock and data age ---------------------------------------------------
// Shared by the status line and the scheduled tape so both judge the data alike.
function dataHealth(now) {
  // Warnings carry their own time: a failed fetch keeps the previous list.
  const times = [Date.parse(data?.generatedAt), Date.parse(data?.warnings?.checkedAt)].filter(Number.isFinite);
  const age = now - Math.min(...times);
  const old = times.length > 0 && age > STALE_MS;
  const stale = !times.length || old || !data?.warnings;
  const quakeLate = !(now - Date.parse(quakes?.checkedAt) < QUAKE_LATE_MS);
  // The other sources keep generatedAt fresh, so the weather is judged by its own times.
  const weather = data?.weather;
  const weatherLate = now - Date.parse(weather?.observedAtIso) > WEATHER_LATE_MS
    || now - Date.parse(weather?.forecastAt) > FORECAST_LATE_MS;
  const warningsLate = Boolean(data?.warnings)
    && !(now - Date.parse(data?.warnings?.checkedAt) < WARNINGS_LATE_MS);
  return { times, age, stale, old, weatherLate, warningsLate, quakeLate };
}

function renderStatus(now) {
  text("clockTime", fmtTime.format(now));
  text("clockDate", fmtDate.format(now));

  const el = $("status");
  if (!data) {
    el.textContent = loadError || "載入中…";
    el.classList.toggle("stale", Boolean(loadError));
    return;
  }
  const { times, age, stale, weatherLate, warningsLate, quakeLate } = dataHealth(now);
  el.classList.toggle("stale", stale || weatherLate || warningsLate || quakeLate);
  const problems = stale ? ["資料過舊，警示可能漏報"]
    : [weatherLate && "氣象停止更新", warningsLate && "特報停止更新", quakeLate && "地震偵測中斷"].filter(Boolean);
  el.textContent = `${problems.map((problem) => `${problem}・`).join("")}更新於 ${times.length ? ago(age) : "--"}`;
}

// ---- Weather --------------------------------------------------------------
function renderTemp(id, celsius) {
  text(id, withUnit(celsius, "°"));
  $(id).style.color = isNum(celsius) ? tempColor(Number(celsius)) : "";
}

function renderWeather(weather) {
  // The backup is for another place, so the card names it.
  text("weatherTitle", `${weather?.station || "農工中心"}氣象`);
  if (weather?.backup) {
    const note = document.createElement("small");
    note.textContent = "備援資料，農工中心無更新";
    $("weatherTitle").append(note);
  }
  const current = weather?.current || {};
  const today = weather?.today || {};
  renderTemp("todayLow", today.lowC);
  renderTemp("todayHigh", today.highC);
  renderTemp("currentTemp", current.temperatureC);
  text("todayPop", withUnit(today.rainProbabilityPercent, "%"));
  renderTemp("currentAt", current.apparentTemperatureC);
  text("currentRh", withUnit(current.humidityPercent, "%"));
  text("currentRain", withUnit(current.hourlyRainMm, " mm"));
  text("clockSun", current.sunrise && current.sunset ? `日出 ${current.sunrise}　日落 ${current.sunset}` : "");
}

function renderWeatherAge(weather, now) {
  const at = Date.parse(weather?.observedAtIso);
  const late = now - at > WEATHER_LATE_MS;
  $("weatherObserved").classList.toggle("late", late);
  text("weatherObserved", weather?.observedAt
    ? `觀測 ${weather.observedAt}${late ? `（${ago(now - at)}）` : ""}` : "無資料");
}

// True when an image is due: a new period has begun, or it is not showing.
function imageDue(img, every) {
  const period = String(Math.floor(Date.now() / every));
  if (img.dataset.period === period && img.naturalWidth) return false;
  img.dataset.period = period;
  return true;
}

const IMAGERY = [
  { id: "satellite", url: SATELLITE_URL },
  // Only GitHub Pages has the fallback; its picture shows its own time.
  { id: "radar", url: RADAR_URL, fallback: "./data/radar.png" },
];

// Each picture is loaded aside first, so a failure never replaces a good one.
function renderImagery() {
  for (const { id, url, fallback } of IMAGERY) {
    const img = $(`${id}Image`);
    if (!imageDue(img, IMAGERY_MS)) continue;
    const load = (src, onerror, at) => {
      const next = new Image();
      next.onload = () => {
        img.src = next.src;
        img.hidden = false;
        img.dataset.at = at;
        delete img.dataset.failed;
        renderImageryAge(Date.now());
      };
      next.onerror = onerror;
      next.src = `${src}?t=${Date.now()}`;
    };
    const failed = () => {
      delete img.dataset.period; // ask again at the next poll
      img.dataset.failed = "yes";
      renderImageryAge(Date.now());
    };
    load(url, () => {
      if (fallback && img.hidden) load(fallback, failed, 0);
      else failed();
    }, Date.now());
  }
}

function renderImageryAge(now) {
  for (const { id } of IMAGERY) {
    const img = $(`${id}Image`);
    const at = Number(img.dataset.at);
    const note = img.hidden ? (img.dataset.failed ? "圖片暫時無法載入" : "")
      : at === 0 ? "即時圖無法載入，此為備用圖"
      : now - at > IMAGERY_LATE_MS ? `未更新，${ago(now - at)}的圖` : "";
    $(`${id}Note`).hidden = !note;
    text(`${id}Note`, note);
  }
}

// ---- Water ----------------------------------------------------------------
const WATER_LATE_MS = 2 * 3600_000; // far more than the 10-minute refresh; GitHub Pages is slower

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

// The browser loads the station camera's current still itself, hourly, and every
// minute while it fails. The Worker cannot: the camera host does not answer Cloudflare.
function renderCamera(water) {
  const img = $("waterShot");
  const show = (ok, label = "") => {
    img.hidden = !ok;
    $("waterShotFallback").hidden = ok;
    text("waterShotTime", label);
  };
  if (!water?.imageUrl) return show(false);
  if (!imageDue(img, IMAGE_MS)) return;
  img.onload = () => {
    const at = new Date();
    show(true, `截圖 ${fmtDay.format(at)} ${fmtTime.format(at)}`);
  };
  img.onerror = () => show(false);
  img.src = `${water.imageUrl}${water.imageUrl.includes("?") ? "&" : "?"}t=${Date.now()}`;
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

// ---- Power (台電負載) ------------------------------------------------------
const fmtInt = (value) => Math.round(Number(value)).toLocaleString("en-US");

function renderTime(id, iso, now, lateMs, showDate = false) {
  const el = $(id);
  const at = Date.parse(iso);
  const valid = Number.isFinite(at);
  el.classList.toggle("late", valid && now - at > lateMs);
  el.textContent = valid
    ? `${showDate ? `${fmtDay.format(at)} ` : ""}${fmtTime.format(at)}`
    : "--";
}

function renderPowerAge(power, now) {
  renderTime("powerTime", power?.publishedAt, now, POWER_LATE_MS);
}

function renderPower(power, now = Date.now()) {
  const usage = isNum(power?.usagePercent) ? Number(power.usagePercent) : null;
  const arc = $("powerArc");
  arc.style.visibility = usage > 0 ? "" : "hidden"; // round line ends show a dot at zero length
  if (usage != null) {
    const clamped = Math.min(100, Math.max(0, usage));
    arc.style.stroke = powerColor(clamped);
    arc.setAttribute("stroke-dasharray", `${clamped} 100`);
    $("powerGauge").setAttribute("aria-label", `台電負載使用率 ${plainNumber(usage, 1)}%`);
  } else {
    arc.style.stroke = "";
    arc.setAttribute("stroke-dasharray", "0 100");
  }
  text("powerPercent", usage != null ? `${plainNumber(usage, 1)}%` : "--");
  text("powerLoad", isNum(power?.load) ? `${fmtInt(power.load)} 萬瓩` : "--");
  text("powerPeak", isNum(power?.peakLoad) ? `${fmtInt(power.peakLoad)} 萬瓩` : "--");

  const state = evaluatePower(power, now).state;
  $("powerDot").dataset.state = state;
  text("powerState", POWER_STATE_NAMES[state]);
  renderPowerAge(power, now);
}

// ---- Reservoir (石門水庫) --------------------------------------------------
function renderReservoirAge(reservoir, now) {
  renderTime("reservoirTime", reservoir?.observedAt, now, RESERVOIR_LATE_MS, true);
}

function renderReservoir(reservoir, now = Date.now()) {
  const percent = isNum(reservoir?.percent) ? Number(reservoir.percent) : null;
  const water = $("reservoirWater");
  if (percent != null) {
    const clamped = Math.min(100, Math.max(0, percent));
    const top = 140 - (clamped / 100) * (140 - 28);
    water.setAttribute("y", String(top));
    water.setAttribute("height", String(140 - top));
    water.style.fill = reservoirColor(clamped);
    water.style.opacity = "0.32";
    text("reservoirPercent", `${plainNumber(percent, 1)}%`);
  } else {
    water.setAttribute("y", "140");
    water.setAttribute("height", "0");
    water.style.fill = "";
    text("reservoirPercent", "--");
  }
  text("reservoirFullLabel", isNum(reservoir?.fullLevelM)
    ? `滿水位 ${Number(reservoir.fullLevelM).toFixed(1)} m` : "滿水位 -- m");
  text("reservoirLevel", isNum(reservoir?.levelM) ? `${Number(reservoir.levelM).toFixed(2)} m` : "--");
  text("reservoirStorage", isNum(reservoir?.storage)
    ? `${Math.round(Number(reservoir.storage)).toLocaleString("en-US")} 萬 m³` : "--");
  if (isNum(reservoir?.changeTodayM)) {
    const change = Number(reservoir.changeTodayM);
    text("reservoirChange", `${change >= 0 ? "+" : ""}${change.toFixed(2)} m`);
  } else text("reservoirChange", "--");
  renderReservoirAge(reservoir, now);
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
  renderWeatherAge(data?.weather, now);
  renderWaterAge(data?.water, now);
  renderPowerAge(data?.power, now);
  renderReservoirAge(data?.reservoir, now);
  renderImageryAge(now);
}

function newerPower(primary, fallback) {
  if (!primary) return fallback ?? null;
  if (!fallback) return primary;
  const a = Date.parse(primary.publishedAt);
  const b = Date.parse(fallback.publishedAt);
  if (Number.isFinite(a) && Number.isFinite(b)) return a >= b ? primary : fallback;
  if (Number.isFinite(a)) return primary;
  if (Number.isFinite(b)) return fallback;
  return primary;
}

async function load() {
  // On its own: an earthquake must show even if the other data fails.
  quakes = await getJson("./data/quakes.json").catch(() => quakes);
  // The power data is part of quakes.json; power.json is the old place, kept for a while.
  const powerRequest = quakes?.power ?? getJson("./data/power.json").catch(() => null);
  try {
    data = await getJson("./data/summary.json");
    data.power = newerPower(await powerRequest, data.power);
    if (!("reservoir" in data)) { // the test page brings its own
      data.reservoir = storedReservoir(localStorage);
      const current = data;
      refreshReservoir(localStorage).then((reservoir) => { // may take long: the rest must not wait
        if (data !== current) return; // a later load shows it
        data.reservoir = reservoir;
        renderReservoir(reservoir);
      }).catch(console.error);
    }
    renderWeather(data.weather);
    renderWater(data.water);
    renderPower(data.power);
    renderReservoir(data.reservoir);
  } catch (error) {
    // Keep showing the last data; its age is on screen.
    loadError = "資料載入失敗，自動重試中";
    console.error(error);
  }
  renderImagery();
  loaded = true;
  tick();
}

// ---- Self-update -----------------------------------------------------------
// The TV page is never reloaded by hand, so it reloads itself once a new version
// is deployed. index.html is left out: the CDN may inject per-request markup
// there, which would look like an endless stream of updates.
const CODE_FILES = ["./app.js", "./alert.js", "./notice.js", "./cameras.js", "./gauge-color.js", "./temp-color.js", "./styles.css"];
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

// DEMO-ONLY: the test page (demo/) opens the tape outside its scheduled hours.
function showNoticeNow() {
  const now = Date.now();
  demoSlot = { id: `demo-${now}-${++demoSeq}`, until: now + NOTICE_MS };
  tick();
}

// DEMO-ONLY: the test page (demo/) starts each simulated state as a new alarm.
function forgetAlarms() {
  alarmNotice = { seen: {}, until: 0 };
  saveAlarmNotice();
}

// DEMO-ONLY: the test page (demo/) calls this to show new simulated data immediately.
export { forgetAlarms, load, showNoticeNow };
