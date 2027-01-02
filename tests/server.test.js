import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import {
  parseWaterRows,
  parseRiverStations,
  parseWStationDetail,
  parseWaterChart,
  parseOpenDataStation,
  buildOpenDataChart,
  parseRainProbability,
  parseForecastTemps,
  parseRainSlots,
  parseWarnings,
  parseObservedTime,
  parseTaipeiTime,
  parsePower,
  appendWaterHistory,
  POWER_URL,
  readScriptVar,
  getQuakes,
  checkBackups,
  clearFetchCache,
  QUAKE_CRON,
  quakeTrigger,
  parseQuakeList,
  parseQuakeReport,
  parseScwebList,
  parseScwebReport,
  parseNcdrFeed,
  parseNcdrCap,
  parseNcdrActive,
  parseNcdrWarning,
  getBackupWarnings,
  CWA_QUAKE_LIST_URL,
  SCWEB_HOME_URL,
  SCWEB_DETAIL_BASE,
  NCDR_FEED_URL,
  NCDR_ACTIVE_URL,
  CWA_GT_URL,
  taipeiClock,
  WEATHER_STATION,
  WEATHER_TOWN,
  CWA_WARN_CONTENT_URL,
  CWA_WARN_TOWN_URL,
  TARGET_STATION_NO,
  WATER_OPENDATA_URL,
} from "../scripts/sources.mjs";
import { activeQuakes, evaluateAlert, evaluatePower, intensityRank, quakeMoreText } from "../docs/alert.js";
import { collect } from "../scripts/collect.mjs";
import * as worker from "../worker/index.js";
import { tempColor } from "../docs/temp-color.js";
import { powerColor, reservoirColor } from "../docs/gauge-color.js";
import { parseReservoir, refreshReservoir, RESERVOIR_DAILY_URL, RESERVOIR_HOURLY_URL, storedReservoir } from "../docs/reservoir.js";


const ncdrFixture = (name) => readFile(new URL(`./fixtures/ncdr/${name}`, import.meta.url), "utf-8");

const atomFeed = (entries) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:cap="urn:oasis:names:tc:emergency:cap:1.1">
${entries.map((entry) => `<entry>
  <id>${entry.id ?? entry.title}</id>
  <title>${entry.title}</title>
  <updated>${entry.updated ?? "2026-12-31T02:00:00+08:00"}</updated>
  <author><name>${entry.author ?? "中央氣象署"}</name></author>
  <link rel="alternate" href="${entry.url}" />
  <cap:msgType>${entry.msgType ?? "Alert"}</cap:msgType>
</entry>`).join("")}
</feed>`;

function mockNcdrFetch(t, handler, start = Date.parse("2026-12-31T02:00:00Z")) {
  clearFetchCache();
  let clock = start;
  t.mock.method(Date, "now", () => (clock += 10_000));
  const warns = [];
  const errors = [];
  const logs = [];
  t.mock.method(console, "warn", (message) => { warns.push(String(message)); });
  t.mock.method(console, "error", (message) => { errors.push(String(message)); });
  t.mock.method(console, "log", (message) => { logs.push(String(message)); });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const link = String(url);
    calls.push(link);
    return handler(link);
  });
  return { calls, warns, errors, logs };
}

test("parseWaterRows extracts stream, station and bank heights from a row", () => {
  const html = `
    <tr>
      <td>老街溪</td>
      <td>新街橋</td>
      <td>0.75m</td>
      <td>4.25m</td>
      <td>3.88m</td>
    </tr>
  `;

  assert.deepEqual(parseWaterRows(html), [
    {
      text: "老街溪 新街橋 0.75m 4.25m 3.88m",
      stream: "老街溪",
      station: "新街橋",
      waterLevel: "0.75m",
      leftBankHeight: "4.25m",
      rightBankHeight: "3.88m",
    },
  ]);
});

test("parseRiverStations stitches Default.aspx repeater fields by index", () => {
  // Mirrors the real markup: fields share a numeric suffix but appear in a
  // fixed order (stream, location anchor, hidden lat/lon, level, alert image).
  const html = `
    <span id="CPH_Content_repWater2_labSTREAM_96">新街溪</span>
    <a id="CPH_Content_repWater2_hlkLocationTitle_96" onClick="Zoom(13,24.9628,121.23013);">新街橋</a>
    <input type="hidden" id="CPH_Content_repWater2_hidLon_96" value="121.23013" />
    <input type="hidden" id="CPH_Content_repWater2_hidLat_96" value="24.9628" />
    <span id="CPH_Content_repWater2_labWater2_96">0.75m</span>
    <img id="CPH_Content_repWater2_imgLevel_96" class="form_img_01" src="images/level5.png" />
    <span id="CPH_Content_repWater2_labSTREAM_3">新屋溪</span>
    <a id="CPH_Content_repWater2_hlkLocationTitle_3" onClick="Zoom(13,25.01137,121.05994);">觀新橋</a>
    <span id="CPH_Content_repWater2_labWater2_3">1.3m</span>
  `;

  const stations = parseRiverStations(html);
  const xinjie = stations.find((s) => s.station === "新街橋");

  assert.deepEqual(xinjie, {
    index: "96",
    stream: "新街溪",
    station: "新街橋",
    waterLevel: "0.75m",
    lat: "24.9628",
    lon: "121.23013",
    levelImg: "images/level5.png",
  });
  // The second (sparser) entry is still parsed by its own index.
  assert.equal(stations.find((s) => s.station === "觀新橋")?.waterLevel, "1.3m");
});

test("parseWStationDetail pulls level, bank height, time and live image from a POI item", () => {
  const item = {
    Type: "WSTATION",
    Status: "GREEN",
    Name: "新街橋",
    Longitude: 121.23013,
    Latitude: 24.9628,
    Description:
      "\r\n名稱：新街橋<br/>\r\n高度水位：0.75m<br/>\r\n河岸高度：3.88m<br/>\r\n" +
      "資料時間：2026/6/18 下午 06:50:00<br/>\r\n" +
      "<img class='map-inner-wstation-photo' src=\"https://video3.wrbtycg.tw/node/image/abc?live=1\"></img>\r\n",
  };

  assert.deepEqual(parseWStationDetail(item), {
    station: "新街橋",
    level: "0.75m",
    bankHeight: "3.88m",
    observedAt: "2026/6/18 下午 06:50:00",
    imageUrl: "https://video3.wrbtycg.tw/node/image/abc?live=1",
    lat: "24.9628",
    lon: "121.23013",
  });
});

test("parseWaterChart reads banks, alert levels and series from the D3 detail page", () => {
  // Mirrors the inline JS that D3_reservior_mountain.aspx embeds for a station.
  const html = `
    <div style="border-radius: 5px 5px 0 0;">新街橋</div>
    <div>(水位海拔高 124.65 m)</div>
    config1.noAlertLevel = "1.55";
    config1.yellowAlerLevel = "2.38";
    config1.redAlertLevel = "2.88";
    config1.maxValue = "3.88";
    config1.r_stopgo_m = "0";
    config1.RIGHTHEIGHT = "3.88";
    config1.LEFTHEIGHT = "4.25";
    //config1.station = "新街橋";
    var gauge2 = loadLiquidFillGauge("fillgauge2", "0.76", config1);
    var aHighChartsTime = "2026-06-18 16:30:00 ~ 2026-06-18 19:59:59";
    var yData = [0.75,0.76,0.76];
    var ABS_HEIGHTData = [124.643,124.653,124.653];
    var yRainData = [0,0,0];
  `;

  assert.deepEqual(parseWaterChart(html), {
    station: "新街橋",
    absoluteHeightM: 124.65,
    currentLevelM: 0.76,
    leftBankM: 4.25,
    rightBankM: 3.88,
    redAlertM: 2.88,
    yellowAlertM: 2.38,
    noAlertM: 1.55,
    stopgoM: 0,
    timeRange: "2026-06-18 16:30:00 ~ 2026-06-18 19:59:59",
    waterSeries: [0.75, 0.76, 0.76],
    absHeightSeries: [124.643, 124.653, 124.653],
    rainSeries: [0, 0, 0],
  });
});

const OPEN_DATA_XML = `<?xml version="1.0" encoding="UTF-8"?><ROOT>
  <DATA><DATATIME>2026-12-24 06:00:00</DATATIME><STATION>黃厝橋水位</STATION><STATION_ID>DR0-403</STATION_ID><WATERHEIGHT_M></WATERHEIGHT_M><PHOTO_PATH></PHOTO_PATH><RedAlertLevel>3.5</RedAlertLevel><YellowAlertLevel>3.5</YellowAlertLevel></DATA>
  <DATA><DATATIME>2026-12-26 07:00:00</DATATIME><LON>121.23013</LON><LAT>24.9628</LAT><STATION>新街橋</STATION><STATION_ID>20160519140201</STATION_ID><TOWN>中壢區</TOWN><WATERHEIGHT_M>0.76</WATERHEIGHT_M><PHOTO_PATH>&lt;img width=320 border=0 src=https://video3.wrbtycg.tw/node/image/abc&gt;</PHOTO_PATH><RedAlertLevel>2.88</RedAlertLevel><YellowAlertLevel>2.38</YellowAlertLevel></DATA>
</ROOT>`;

test("parseOpenDataStation picks the station by id and unwraps the photo URL", () => {
  assert.deepEqual(parseOpenDataStation(OPEN_DATA_XML), {
    station: "新街橋",
    observedAt: "2026-12-26 07:00:00",
    levelM: 0.76,
    yellowAlertM: 2.38,
    redAlertM: 2.88,
    imageUrl: "https://video3.wrbtycg.tw/node/image/abc",
    lat: "24.9628",
    lon: "121.23013",
  });
  assert.equal(parseOpenDataStation(OPEN_DATA_XML, "nope"), null);
});

test("buildOpenDataChart matches the winfo cross-section and rejects blank levels", () => {
  const chart = buildOpenDataChart(parseOpenDataStation(OPEN_DATA_XML));
  assert.equal(chart.absoluteHeightM, 124.65); // winfo shows 124.65 m at 0.76 m
  assert.equal(chart.currentLevelM, 0.76);
  assert.equal(chart.leftBankM, 4.25);
  assert.equal(chart.rightBankM, 3.88);
  assert.equal(chart.redAlertM, 2.88);
  // An empty reading must not be drawn as 0 m.
  assert.equal(buildOpenDataChart(parseOpenDataStation(OPEN_DATA_XML, "DR0-403")), null);
});

test("parseRainProbability takes today's highest 12h PoP from the 3hr module", () => {
  // D1 = today, D2 = tomorrow. PoP cells reference a day column via `headers`.
  const html = `
    <th id="PC3_D1" headers="PC3_D" colspan="2">06/18<br>星期四</th>
    <th id="PC3_D2" headers="PC3_D" colspan="2">06/19<br>星期五</th>
    <td colspan="3" headers="PC3_Po PC3_D1 PC3_D1H18 PC3_D1H19 PC3_D1H20">20%</td>
    <td colspan="3" headers="PC3_Po PC3_D1 PC3_D1H21 PC3_D1H22 PC3_D1H23">60%</td>
    <td colspan="3" headers="PC3_Po PC3_D2 PC3_D2H00 PC3_D2H01 PC3_D2H02">10%</td>
  `;
  const now = new Date("2026-06-18T10:00:00Z"); // 2026/06/18 18:00 Asia/Taipei

  assert.deepEqual(parseRainProbability(html, now), {
    date: "06/18",
    probabilityPercent: 60,
  });
});

test("parseRainProbability returns null when today's date is absent", () => {
  const html = `
    <th id="PC3_D1" headers="PC3_D">06/19<br>星期五</th>
    <td headers="PC3_Po PC3_D1 PC3_D1H00">30%</td>
  `;
  const now = new Date("2026-06-18T10:00:00Z");
  assert.deepEqual(parseRainProbability(html, now), {
    date: "06/18",
    probabilityPercent: null,
  });
});

test("parseTaipeiTime reads both official formats", () => {
  assert.equal(parseTaipeiTime("2026-12-29 23:30:00"), "2026-12-29T15:30:00.000Z");
  assert.equal(parseTaipeiTime("2026/6/18 下午 06:50:00"), "2026-06-18T10:50:00.000Z");
  assert.equal(parseTaipeiTime("2026/6/18 上午 12:10:00"), "2026-06-17T16:10:00.000Z");
  assert.equal(parseTaipeiTime(""), null);
});

test("parseRainSlots turns cells into absolute slots across the year boundary", () => {
  // Real layout: a cut-short first hour, 3-hour groups, then single 3-hourly columns.
  const html = `
    <th id="PC3_D1" headers="PC3_D">12/31<br>星期四</th>
    <th id="PC3_D2" headers="PC3_D" colspan="4">01/01<br>星期五</th>
    <td headers="PC3_Po PC3_D1 PC3_D1H23">90%</td>
    <td colspan="3" headers="PC3_Po PC3_D2 PC3_D2H00 PC3_D2H01 PC3_D2H02">20%</td>
    <td headers="PC3_Po PC3_D2 PC3_D2H03">-</td>
    <td headers="PC3_Po PC3_D2 PC3_D2H06">10%</td>
  `;
  assert.deepEqual(parseRainSlots(html, new Date("2026-12-31T15:30:00Z")), [
    { start: "2026-12-31T15:00:00.000Z", end: "2026-12-31T16:00:00.000Z", pop: 90 },
    { start: "2026-12-31T16:00:00.000Z", end: "2026-12-31T19:00:00.000Z", pop: 20 },
    { start: "2026-12-31T22:00:00.000Z", end: "2027-01-01T01:00:00.000Z", pop: 10 },
  ]);
});

const warnScripts = ({ all = [], content = {}, town = [], extra = "" }) => [
  `var WarnAll = ${JSON.stringify(all)}; var WarnContent = ${JSON.stringify(content)};
   var WarnContent_TyWind = []; ${extra || "var WarnContent_W33 = [];"}`,
  `var WarnTown = {'6800200':${JSON.stringify(town)},'6800500':['W25-3']};`,
];

test("parseWarnings only takes warnings in force for 中壢區", () => {
  assert.deepEqual(parseWarnings(...warnScripts({ all: ["W25", "FIFOWS"] })), []);

  const content = { W25: { C: { title: "陸上強風特報", issued: "2026/12/29 22:24", validto: "2026/12/30 05:00" } } };
  assert.deepEqual(parseWarnings(...warnScripts({ content, town: ["W25-1", "W26-1", "W26-2", "W27"] })), [
    { code: "W25-1", name: "陸上強風特報（黃色燈號）", area: "中壢區", severe: true,
      issuedAt: "2026-12-29T14:24:00.000Z", validTo: "2026-12-29T21:00:00.000Z" },
    { code: "W26-1", name: "大雨特報", area: "中壢區", severe: false, issuedAt: null, validTo: null },
    { code: "W26-2", name: "豪雨特報", area: "中壢區", severe: true, issuedAt: null, validTo: null },
    { code: "W27", name: "W27", area: "中壢區", severe: false, issuedAt: null, validTo: null },
  ]);
});

test("parseWarnings raises typhoon warnings until they are cancelled", () => {
  const typhoon = (title) =>
    parseWarnings(...warnScripts({ all: ["TY_WARN"], content: { TY_WARN: { C: { title } } } }));
  assert.equal(typhoon("海上陸上颱風警報")[0].severe, true);
  assert.deepEqual(typhoon("解除颱風警報"), []);
});

test("parseWarnings matches 大雷雨 messages by township", () => {
  const w33 = (Town) =>
    parseWarnings(...warnScripts({
      extra: `var WarnContent_W33 = [{ID:'1',WarnArea:[{County:'桃園市',Town:'${Town}'}]}];`,
    })).map((w) => w.name);
  assert.deepEqual(w33("平鎮區、中壢區"), ["大雷雨即時訊息"]);
  assert.deepEqual(w33("復興區"), []);
});

test("appendWaterHistory sorts, de-duplicates and drops expired readings", () => {
  const now = new Date("2026-12-29T16:00:00Z");
  const history = [["2026-11-01T00:00:00.000Z", 0.5], ["2026-12-29T15:30:00.000Z", 0.8]];
  const next = appendWaterHistory(history, "2026-12-29 23:20:00", 0.79, now);
  assert.deepEqual(next, [["2026-12-29T15:20:00.000Z", 0.79], ["2026-12-29T15:30:00.000Z", 0.8]]);
  assert.deepEqual(appendWaterHistory(next, "2026-12-29 23:30:00", 0.8, now), next);
  assert.deepEqual(appendWaterHistory(next, "", NaN, now), next);
});

test("evaluateAlert applies the 3 h / 5 h rain windows and warning priority", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const at = (h) => new Date(now + h * 3600_000).toISOString();
  const level = (pops, items = []) =>
    evaluateAlert({
      weather: { rainSlots: pops.map(([from, to, pop]) => ({ start: at(from), end: at(to), pop })) },
      warnings: { items },
    }, now).level;

  assert.equal(level([[-1, 2, 90], [2, 5, 10]]), "red");
  assert.equal(level([[-1, 2, 10], [2, 5, 90]]), "red"); // starts inside 3 h
  assert.equal(level([[0, 3, 10], [3, 6, 90]]), "yellow");
  assert.equal(level([[0, 3, 10], [3, 5, 10], [5, 8, 90]]), "normal");
  assert.equal(level([[0, 3, 60], [3, 6, 60]]), "normal");
  assert.equal(level([[0, 3, 60], [3, 6, 70]]), "yellow"); // 70% itself counts
  assert.equal(level([[0, 3, 70], [3, 6, 60]]), "red");
  assert.equal(level([[-3, 0, 90], [0, 6, 10]]), "normal"); // past slot
  assert.equal(level([[-9, 2, 10]]), "unknown"); // forecast runs out
  assert.equal(level([[0, 2, 10], [4, 6, 10]]), "unknown"); // hole in the forecast
  assert.equal(level([]), "unknown");
  assert.equal(evaluateAlert(null, now).level, "unknown");

  const severe = { name: "豪雨特報", severe: true, validTo: at(1) };
  assert.equal(level([[0, 6, 90]], [severe]), "severe");
  assert.equal(level([[0, 6, 90]], [{ ...severe, validTo: at(-1) }]), "red"); // expired
  assert.equal(level([[0, 6, 10]], [{ ...severe, severe: false }]), "normal");
});

test("a forecast that is no longer updated cannot say normal, but it can still warn", () => {
  const now = Date.parse("2026-12-31T00:00:00Z");
  const at = (h) => new Date(now + h * 3600_000).toISOString();
  const alert = (pop, age, more = {}) => evaluateAlert({
    weather: { rainSlots: [{ start: at(-9), end: at(9), pop }], forecastAt: age == null ? undefined : at(-age) }, ...more,
  }, now);
  assert.equal(alert(10, 2.9).level, "normal");
  assert.equal(alert(10, 3.1).level, "unknown");
  assert.equal(alert(10, 3.1).forecastLate, true);
  assert.equal(alert(90, 3.1).level, "red"); // a warning must not end because the source did
  assert.equal(alert(10, null).level, "normal"); // stored before forecastAt existed
  const warnings = { items: [{ code: "W26-1", name: "大雨特報", severe: false }] };
  assert.equal(alert(10, 3.1, { warnings }).level, "red"); // other alerts are not affected
});

test("parseObservedTime finds the year of the station's time", () => {
  const now = Date.parse("2026-12-31T18:30:00Z"); // 2027-01-01 02:30 in Taipei
  assert.equal(parseObservedTime("01/01 (五) 02:00", now), "2026-12-31T18:00:00.000Z");
  assert.equal(parseObservedTime("12/31 (四) 23:00", now), "2026-12-31T15:00:00.000Z");
  assert.equal(parseObservedTime("12/31 (四) 23:00", now + 5 * 3600_000), "2026-12-31T15:00:00.000Z");
  assert.equal(parseObservedTime("", now), null);
});

test("the camera player is the published hls.js 1.7.5 file", async () => {
  const file = await readFile(new URL("../docs/vendor/hls.light.min.js", import.meta.url));
  assert.equal(createHash("sha384").update(file).digest("base64"), "/BeMujhYypqhHfF/9NoUd/mu4azOqthJxhAorPzxz/v+J/NBslwnsuXAKDjKNGMv");
});

test("readScriptVar reads literals without executing the script", () => {
  const script = `// Updated
var A = {'x':['1',2,-3.5,true,null,],"y":{z:'it\\'s\\n\\u4e2d'}, /* c */ 'w':'a'+
  'b'};
var GT = {
\t'M024':{'C_T':'16'},
\t'M025':{'C_T':'17'}
};
var Evil = alert(1);
var Later = {'M099':1};`;
  assert.deepEqual(readScriptVar(script, "A"), { x: ["1", 2, -3.5, true, null], y: { z: "it's\n中" }, w: "ab" });
  assert.deepEqual(readScriptVar(script, "GT", "M024"), { C_T: "16" });
  assert.equal(readScriptVar(script, "GT", "M099"), undefined); // belongs to a later var
  assert.equal(readScriptVar(script, "Nope"), undefined);
  assert.throws(() => readScriptVar(script, "Evil"), /Unexpected data format/);
});

test("parseWarnings fails loudly when the source changes format", () => {
  assert.throws(() => parseWarnings("var Other = 1;", "var WarnTown = {'6800200':[]};"), /changed format/);
  assert.throws(() => parseWarnings("var WarnAll = [];", "var WarnTown = {};"), /changed format/);
});

test("parseNcdrActive reads only CWA warning entries from the Atom feed", async () => {
  assert.deepEqual(parseNcdrActive(await ncdrFixture("active.xml")), [{
    title: "強風",
    updatedAt: "2026-12-30T22:59:54+08:00",
    msgType: "Update",
    url: "https://alerts.ncdr.nat.gov.tw/Capstorage/CWA/2026/Weather_warnings_WIND/fifows_strong-wind_202612302259.cap",
  }]);
  assert.deepEqual(parseNcdrActive(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`), []);
  assert.throws(() => parseNcdrActive("<html></html>"), /格式改變/);
});

test("parseNcdrWarning rejects non-covering, non-Actual and cancelled CAP alerts", async () => {
  const rain = await ncdrFixture("rain.xml");
  assert.equal(parseNcdrWarning(rain), null);
  const covering = rain
    .replaceAll("臺東縣蘭嶼鄉", "桃園市中壢區")
    .replace("<value>1001416</value>", "<value>999999</value>"); // geocode is not used
  assert.deepEqual(parseNcdrWarning(covering), {
    code: "W26-1",
    name: "大雨特報",
    area: "中壢區",
    severe: false,
    issuedAt: "2026-12-23T19:05:00.000Z",
    validTo: "2026-12-24T03:00:00.000Z",
    backup: true,
  });
  assert.equal(parseNcdrWarning(covering.replace("<status>Actual</status>", "<status>Test</status>")), null);
  assert.equal(parseNcdrWarning(covering.replace("<msgType>Alert</msgType>", "<msgType>Cancel</msgType>")), null);
  assert.equal(parseNcdrWarning(covering.replace("<headline>大雨特報</headline>", "<headline>解除大雨特報</headline>")), null);
  assert.equal(parseNcdrWarning(await ncdrFixture("rain-cancel.xml")), null);
  assert.throws(() => parseNcdrWarning("<html></html>"), /格式改變/);
});

test("parseNcdrWarning applies the township rule and reads wind, thunderstorm and typhoon", async () => {
  const wind = await ncdrFixture("wind.xml");
  assert.equal(parseNcdrWarning(wind), null);
  const coveringWind = wind.replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市中壢區</areaDesc>");
  assert.deepEqual(parseNcdrWarning(coveringWind), {
    code: "W25-1",
    name: "陸上強風特報（黃色燈號）",
    area: "中壢區",
    severe: true,
    issuedAt: "2026-12-30T14:54:00.000Z",
    validTo: "2026-12-31T15:00:00.000Z",
    backup: true,
  });
  // A county-level areaDesc covers the target township; another township does not.
  assert.equal(
    parseNcdrWarning(wind.replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市</areaDesc>")).area,
    "中壢區",
  );
  assert.equal(
    parseNcdrWarning(wind.replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市平鎮區</areaDesc>")),
    null,
  );
  // Higher wind levels map to W25-2 and W25-3.
  const orange = coveringWind.replace("<value>強風黃色燈號</value>", "<value>強風橙色燈號</value>");
  assert.equal(parseNcdrWarning(orange).code, "W25-2");
  assert.equal(parseNcdrWarning(orange).name, "陸上強風特報（橙色燈號）");
  const red = coveringWind.replace("<value>強風黃色燈號</value>", "<value>強風紅色燈號</value>");
  assert.equal(parseNcdrWarning(red).code, "W25-3");

  const thunder = await ncdrFixture("thunderstorm.xml");
  assert.equal(parseNcdrWarning(thunder), null);
  const coveringThunder = thunder.replace("新北市貢寮區", "桃園市中壢區");
  assert.deepEqual(parseNcdrWarning(coveringThunder), {
    code: "W33",
    name: "大雷雨即時訊息",
    area: "中壢區",
    severe: true,
    issuedAt: "2026-12-19T09:40:00.000Z",
    validTo: "2026-12-19T10:40:00.000Z",
    backup: true,
  });

  assert.deepEqual(parseNcdrWarning(await ncdrFixture("typhoon-land.xml")), {
    code: "TY_WARN",
    name: "海上陸上颱風警報",
    area: "臺灣",
    severe: true,
    issuedAt: "2026-10-23T03:30:00.000Z",
    validTo: "2026-10-23T07:30:00.000Z",
    backup: true,
  });
  assert.equal(parseNcdrWarning(await ncdrFixture("typhoon-cancel.xml")), null);
});

test("parseNcdrWarning chooses the highest covering info block and keeps unknown levels", async () => {
  const rain = await ncdrFixture("rain.xml");
  const info = rain.match(/<info>[\s\S]*?<\/info>/)[0];
  const makeInfo = (area, level, effective) => info
    .replace("臺東縣蘭嶼鄉", area)
    .replace("<value>大雨</value>", `<value>${level}</value>`)
    .replace("<effective>2026-12-24T03:05:00+08:00</effective>", `<effective>${effective}</effective>`);
  const cap = rain.replace(info, () => [
    makeInfo("臺東縣蘭嶼鄉", "超大豪雨", "2026-12-24T01:00:00+08:00"),
    makeInfo("桃園市中壢區", "大雨", "2026-12-24T02:00:00+08:00"),
    makeInfo("桃園市", "豪雨", "2026-12-24T03:00:00+08:00"),
  ].join(""));
  const item = parseNcdrWarning(cap);
  assert.equal(item.code, "W26-2");
  assert.equal(item.name, "豪雨特報");
  assert.equal(item.severe, true);
  assert.equal(item.issuedAt, "2026-12-23T19:00:00.000Z");

  const covering = rain.replaceAll("臺東縣蘭嶼鄉", "桃園市中壢區");
  for (const [level, code, name] of [
    ["豪雨", "W26-2", "豪雨特報"],
    ["大豪雨", "W26-3", "大豪雨特報"],
    ["超大豪雨", "W26-4", "超大豪雨特報"],
  ]) {
    const item = parseNcdrWarning(covering.replace("<value>大雨</value>", `<value>${level}</value>`));
    assert.equal(item.code, code);
    assert.equal(item.name, name);
    assert.equal(item.severe, true);
  }
  const unknownRain = covering.replace("<value>大雨</value>", "<value>未知等級</value>");
  assert.equal(parseNcdrWarning(unknownRain).code, "W26-2");
  assert.equal(parseNcdrWarning(unknownRain).name, "大雨特報");
  assert.equal(parseNcdrWarning(unknownRain).severe, true);

  const wind = (await ncdrFixture("wind.xml"))
    .replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市中壢區</areaDesc>")
    .replace("<value>強風黃色燈號</value>", "<value>強風紫色燈號</value>");
  assert.equal(parseNcdrWarning(wind).code, "W25-1");
  assert.equal(parseNcdrWarning(wind).name, "陸上強風特報(黃色燈號)");
});

test("getBackupWarnings replaces the same kind and keeps valid previous items", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const wind = (await ncdrFixture("wind.xml"))
    .replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市中壢區</areaDesc>");
  const { calls } = mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL)
      return new Response(atomFeed([{ title: "強風", url: windUrl }]));
    if (url === windUrl) return new Response(wind);
    return new Response("", { status: 503 });
  });
  const previous = {
    items: [
      { code: "W25-1", name: "old wind", area: "中壢區", severe: true,
        issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString(), backup: true },
      { code: "W25-2", name: "old wind 2", area: "中壢區", severe: true,
        issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString(), backup: true },
      { code: "W26-1", name: "old backup rain", area: "中壢區", severe: false,
        issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString(), backup: true },
      { code: "W27", name: "濃霧特報", area: "中壢區", severe: false,
        issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString() },
    ],
    checkedAt: "2026-12-31T00:30:00.000Z",
    source: CWA_WARN_CONTENT_URL,
  };
  const result = await getBackupWarnings(previous, now);
  assert.deepEqual(result.items.map((item) => item.name), ["陸上強風特報（黃色燈號）", "濃霧特報"]);
  assert.equal(result.items[0].backup, true);
  assert.equal(result.checkedAt, previous.checkedAt);
  assert.equal(result.source, previous.source);
  assert.equal(result.backupAt, new Date(now).toISOString());
  assert.deepEqual(calls, [NCDR_ACTIVE_URL, windUrl]);
});

test("getBackupWarnings removes a previous item on list or CAP cancellation", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const rainUrl = "https://example.test/caps/rain.cap";
  const covering = (await ncdrFixture("rain.xml")).replaceAll("臺東縣蘭嶼鄉", "桃園市中壢區");
  const cancel = await ncdrFixture("rain-cancel.xml");
  let msgType = "Cancel";
  let cap = covering;
  mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL)
      return new Response(atomFeed([{ title: "降雨", url: rainUrl, msgType }]));
    if (url === rainUrl) return new Response(cap);
    return new Response("", { status: 503 });
  });
  const previous = {
    items: [{ code: "W26-1", name: "old rain", area: "中壢區", severe: false,
      issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString(), backup: true }],
    checkedAt: "2026-12-31T00:30:00.000Z",
  };
  assert.deepEqual((await getBackupWarnings(previous, now)).items, []);

  clearFetchCache();
  msgType = "Update";
  cap = cancel;
  assert.deepEqual((await getBackupWarnings(previous, now)).items, []);
});

test("getBackupWarnings drops expired and stale no-expiry previous items", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL) return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
    return new Response("", { status: 503 });
  });
  const base = { area: "中壢區", severe: false };
  const previous = {
    items: [
      { ...base, code: "W27", name: "expired", issuedAt: new Date(now - 3600_000).toISOString(),
        validTo: new Date(now - 60_000).toISOString() },
      { ...base, code: "W28", name: "old no expiry", issuedAt: new Date(now - 4 * 3600_000).toISOString(), validTo: null },
      { ...base, code: "W29", name: "missing issue", issuedAt: null, validTo: null },
      { ...base, code: "W30", name: "fresh no expiry", issuedAt: new Date(now - 2 * 3600_000).toISOString(), validTo: null },
      { ...base, code: "W31", name: "valid", issuedAt: new Date(now - 3600_000).toISOString(),
        validTo: new Date(now + 3600_000).toISOString() },
    ],
    checkedAt: "2026-12-31T00:30:00.000Z",
  };
  const result = await getBackupWarnings(previous, now);
  assert.deepEqual(result.items.map((item) => item.code), ["W30", "W31"]);
});

test("getBackupWarnings warns and continues when one CAP file fails", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const typhoonUrl = "https://example.test/caps/typhoon.cap";
  const typhoon = await ncdrFixture("typhoon-land.xml");
  const { warns } = mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL)
      return new Response(atomFeed([
        { title: "強風", url: windUrl, updated: "2026-12-31T02:00:00+08:00" },
        { title: "颱風", url: typhoonUrl, updated: "2026-12-31T01:00:00+08:00" },
      ]));
    if (url === windUrl) return new Response("", { status: 503 });
    if (url === typhoonUrl) return new Response(typhoon);
    return new Response("", { status: 503 });
  });
  const previous = {
    items: [{ code: "W25-1", name: "old wind", area: "中壢區", severe: true,
      issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString(), backup: true }],
    checkedAt: "2026-12-31T00:30:00.000Z",
  };
  const result = await getBackupWarnings(previous, now);
  assert.ok(warns.some((message) => message.includes(windUrl)));
  assert.deepEqual(result.items.map((item) => item.code), ["TY_WARN", "W25-1"]);
  assert.equal(result.items[0].backup, true);
});

test("getBackupWarnings throws without previous and new items, and sets checkedAt null otherwise", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const wind = (await ncdrFixture("wind.xml"))
    .replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市中壢區</areaDesc>");
  let feed = `<feed xmlns="http://www.w3.org/2005/Atom"></feed>`;
  mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL) return new Response(feed);
    if (url === windUrl) return new Response(wind);
    return new Response("", { status: 503 });
  });
  await assert.rejects(getBackupWarnings(undefined, now), /沒有可用/);

  clearFetchCache();
  feed = atomFeed([{ title: "強風", url: windUrl }]);
  const first = await getBackupWarnings(undefined, now);
  assert.equal(first.checkedAt, null);
  assert.equal(first.backupAt, new Date(now).toISOString());
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].backup, true);

  clearFetchCache();
  feed = `<feed xmlns="http://www.w3.org/2005/Atom"></feed>`;
  const previous = { items: [], checkedAt: "2026-12-31T00:30:00.000Z", source: CWA_WARN_CONTENT_URL };
  const kept = await getBackupWarnings(previous, now);
  assert.equal(kept.checkedAt, previous.checkedAt);
  assert.equal(kept.source, previous.source);
  assert.deepEqual(kept.items, []);
  assert.equal(kept.backupAt, new Date(now).toISOString());
});

test("getBackupWarnings reads five newest thunderstorm entries and warns on more", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const thunder = (await ncdrFixture("thunderstorm.xml")).replace("新北市貢寮區", "桃園市中壢區");
  const urls = Array.from({ length: 6 }, (_, index) => `https://example.test/caps/thunder-${index}.cap`);
  const entries = urls.map((url, index) => ({
    title: "雷雨",
    url,
    updated: new Date(Date.parse("2026-12-31T02:00:00+08:00") - index * 60_000).toISOString(),
  }));
  const { calls, warns } = mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL) return new Response(atomFeed(entries));
    if (urls.includes(url)) return new Response(thunder);
    return new Response("", { status: 503 });
  });
  const result = await getBackupWarnings(undefined, now);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].code, "W33");
  assert.ok(!calls.includes(urls[5]));
  assert.equal(calls.filter((url) => urls.includes(url)).length, 5);
  assert.ok(warns.some((message) => message.includes("6") && message.includes("5")));
});

test("getBackupWarnings throws when the active list fails", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  mockNcdrFetch(t, () => new Response("", { status: 503 }));
  await assert.rejects(getBackupWarnings(undefined, now), /Fetch failed 503/);
});

test("getBackupWarnings keeps one new item per kind with the latest validTo", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const firstUrl = "https://example.test/caps/thunder-1.cap";
  const secondUrl = "https://example.test/caps/thunder-2.cap";
  const base = (await ncdrFixture("thunderstorm.xml")).replace("新北市貢寮區", "桃園市中壢區");
  const earlier = base.replace("2026-12-19T18:40:00+08:00", "2026-12-19T19:00:00+08:00");
  const later = base.replace("2026-12-19T18:40:00+08:00", "2026-12-19T20:00:00+08:00");
  mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL)
      return new Response(atomFeed([
        { title: "雷雨", url: firstUrl, updated: "2026-12-31T02:00:00+08:00" },
        { title: "雷雨", url: secondUrl, updated: "2026-12-31T01:59:00+08:00" },
      ]));
    if (url === firstUrl) return new Response(earlier);
    if (url === secondUrl) return new Response(later);
    return new Response("", { status: 503 });
  });
  const result = await getBackupWarnings(undefined, now);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].code, "W33");
  assert.equal(result.items[0].validTo, "2026-12-19T12:00:00.000Z");
});

test("getBackupWarnings removes W25/W26 when a newer CAP no longer covers the area", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const rainUrl = "https://example.test/caps/rain.cap";
  const thunderUrl = "https://example.test/caps/thunder.cap";
  const wind = await ncdrFixture("wind.xml");
  const rain = await ncdrFixture("rain.xml");
  const thunder = await ncdrFixture("thunderstorm.xml");
  mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL)
      return new Response(atomFeed([
        { title: "強風", url: windUrl, updated: "2026-12-31T02:00:00+08:00" },
        { title: "降雨", url: rainUrl, updated: "2026-12-31T01:30:00+08:00" },
        { title: "雷雨", url: thunderUrl, updated: "2026-12-31T01:00:00+08:00" },
      ]));
    if (url === windUrl) return new Response(wind);
    if (url === rainUrl) return new Response(rain);
    if (url === thunderUrl) return new Response(thunder);
    return new Response("", { status: 503 });
  });
  const validTo = new Date(now + 3600_000).toISOString();
  const previous = {
    items: [
      { code: "W25-1", name: "old wind", area: "中壢區", severe: true,
        issuedAt: "2026-12-30T10:00:00.000Z", validTo, backup: true },
      { code: "W26-1", name: "old rain", area: "中壢區", severe: false,
        issuedAt: "2026-12-23T18:00:00.000Z", validTo, backup: true },
      { code: "W33", name: "old thunder", area: "中壢區", severe: true,
        issuedAt: "2026-12-19T01:00:00.000Z", validTo, backup: true },
    ],
    checkedAt: "2026-12-31T00:30:00.000Z",
  };
  const result = await getBackupWarnings(previous, now);
  assert.ok(!result.items.some((item) => item.code === "W25-1"));
  assert.ok(!result.items.some((item) => item.code === "W26-1"));
  assert.ok(result.items.some((item) => item.code === "W33")); // new rule does not apply to W33

  clearFetchCache();
  const missingIssue = {
    ...previous,
    items: [{ ...previous.items[0], issuedAt: null }],
  };
  const second = await getBackupWarnings(missingIssue, now);
  assert.ok(!second.items.some((item) => item.code === "W25-1"));
});

test("getBackupWarnings keeps a previous warning when the newest CAP file fails", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const { warns } = mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL) return new Response(atomFeed([{ title: "強風", url: windUrl }]));
    return new Response("", { status: 503 });
  });
  const previous = {
    items: [{ code: "W25-1", name: "old wind", area: "中壢區", severe: true,
      issuedAt: "2026-12-30T10:00:00.000Z", validTo: new Date(now + 3600_000).toISOString(), backup: true }],
    checkedAt: "2026-12-31T00:30:00.000Z",
  };
  const result = await getBackupWarnings(previous, now);
  assert.ok(warns.some((message) => message.includes(windUrl)));
  assert.deepEqual(result.items.map((item) => item.code), ["W25-1"]);
});

test("getBackupWarnings keeps a previous warning when the non-covering CAP is not newer", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const wind = await ncdrFixture("wind.xml"); // effective 2026-12-30T14:54:00Z, does not cover 中壢
  mockNcdrFetch(t, (url) => {
    if (url === NCDR_ACTIVE_URL) return new Response(atomFeed([{ title: "強風", url: windUrl }]));
    if (url === windUrl) return new Response(wind);
    return new Response("", { status: 503 });
  });
  const previous = {
    items: [{ code: "W25-1", name: "old wind", area: "中壢區", severe: true,
      issuedAt: "2026-12-30T15:00:00.000Z", validTo: new Date(now + 3600_000).toISOString(), backup: true }],
    checkedAt: "2026-12-31T00:30:00.000Z",
  };
  assert.deepEqual((await getBackupWarnings(previous, now)).items.map((item) => item.code), ["W25-1"]);

  clearFetchCache();
  const equalIssue = {
    ...previous,
    items: [{ ...previous.items[0], issuedAt: "2026-12-30T14:54:00.000Z" }],
  };
  assert.deepEqual((await getBackupWarnings(equalIssue, now)).items.map((item) => item.code), ["W25-1"]);
});

test("collect uses the NCDR warning backup only when getWarnings fails", async (t) => {
  const now = Date.parse("2026-12-31T02:00:00Z");
  const windUrl = "https://example.test/caps/wind.cap";
  const wind = (await ncdrFixture("wind.xml"))
    .replace("<areaDesc>新北市貢寮區</areaDesc>", "<areaDesc>桃園市中壢區</areaDesc>");
  let cwaOk = false;
  const { calls, logs, errors } = mockNcdrFetch(t, (url) => {
    if (url === CWA_WARN_CONTENT_URL)
      return cwaOk ? new Response("var WarnAll = [];\nvar WarnContent = {};") : new Response("", { status: 503 });
    if (url === CWA_WARN_TOWN_URL) return new Response("var WarnTown = {'6800200':[]};");
    if (url === NCDR_ACTIVE_URL) return new Response(atomFeed([{ title: "強風", url: windUrl }]));
    if (url === windUrl) return new Response(wind);
    return new Response("", { status: 503 });
  });
  const previous = {
    warnings: {
      items: [{ code: "W26-1", name: "old rain", area: "中壢區", severe: false,
        issuedAt: new Date(now - 3600_000).toISOString(), validTo: new Date(now + 3600_000).toISOString(), backup: true }],
      checkedAt: "2026-12-31T00:30:00.000Z",
      source: CWA_WARN_CONTENT_URL,
    },
  };
  const result = await collect(previous, [], ["warnings"]);
  const warnings = result.summary.warnings;
  assert.deepEqual(warnings.items.map((item) => item.name), ["陸上強風特報（黃色燈號）"]);
  assert.equal(warnings.checkedAt, previous.warnings.checkedAt);
  assert.equal(warnings.source, previous.warnings.source);
  assert.ok(warnings.backupAt);
  assert.ok(errors.some((message) => message.startsWith("[warnings]")));
  assert.ok(logs.some((message) => message.includes("backup") && message.includes("1")));

  calls.length = 0;
  logs.length = 0;
  cwaOk = true;
  clearFetchCache();
  const ok = await collect({}, [], ["warnings"]);
  assert.ok(!calls.some((url) => url.startsWith("https://alerts.ncdr.nat.gov.tw")));
  assert.ok(!("backupAt" in ok.summary.warnings));
  assert.deepEqual(ok.summary.warnings.items, []);
});

test("collect keeps previous warnings when the NCDR backup also fails", async (t) => {
  const { warns, errors } = mockNcdrFetch(t, (url) => {
    if (url === CWA_WARN_CONTENT_URL || url === CWA_WARN_TOWN_URL || url === NCDR_ACTIVE_URL)
      return new Response("", { status: 503 });
    return new Response("", { status: 503 });
  });
  const previous = {
    warnings: {
      items: [{ code: "W27", name: "濃霧特報", area: "中壢區", severe: false,
        issuedAt: "2026-12-31T00:00:00.000Z", validTo: "2026-12-31T03:00:00.000Z" }],
      checkedAt: "2026-12-31T00:30:00.000Z",
      source: CWA_WARN_CONTENT_URL,
    },
  };
  const result = await collect(previous, [], ["warnings"]);
  assert.deepEqual(result.summary.warnings, previous.warnings);
  assert.ok(errors.some((message) => message.startsWith("[warnings]")));
  assert.ok(warns.some((message) => message.includes("backup")));
});

test("大雨特報 turns the dashboard red, below 豪雨 and until it expires", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const at = (h) => new Date(now + h * 3600_000).toISOString();
  const level = (pop, ...items) =>
    evaluateAlert({ weather: { rainSlots: [{ start: at(-1), end: at(3), pop: 10 }, { start: at(3), end: at(6), pop }] }, warnings: { items } }, now).level;
  const heavy = { code: "W26-1", name: "大雨特報", severe: false, validTo: at(1) };

  assert.equal(level(10, heavy), "red");
  assert.equal(level(90, heavy), "red"); // above the 5-hour yellow
  assert.equal(level(10, { ...heavy, validTo: null }), "red");
  assert.equal(level(10, { ...heavy, validTo: at(-1) }), "normal"); // expired
  assert.equal(level(10, heavy, { code: "W26-2", severe: true }), "severe");
  assert.equal(level(10, { code: "W27", name: "濃霧特報", severe: false }), "normal"); // others stay text only
});

test("evaluateAlert includes the stream's own warning levels", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const at = (h) => new Date(now + h * 3600_000).toISOString();
  const run = (level, { pop = 10, items = [], age = 0.5, water = {} } = {}) =>
    evaluateAlert({
      weather: { rainSlots: [{ start: at(-1), end: at(3), pop: 10 }, { start: at(3), end: at(6), pop }] },
      warnings: { items },
      water: { found: true, level, observedAtIso: at(-age), chart: { yellowAlertM: 2.38, redAlertM: 2.88 }, ...water },
    }, now);

  assert.equal(run("2.37m").level, "normal");
  assert.equal(run("2.38m").level, "yellow"); // reaching the level counts
  assert.equal(run("2.88m").level, "red");
  assert.equal(run("2.95m", { pop: 90 }).level, "red"); // higher of the two wins
  assert.equal(run("0.8m", { pop: 90 }).level, "yellow");
  assert.equal(run("2.95m", { items: [{ severe: true }] }).level, "severe");

  assert.equal(run("0.8m", { age: 4 }).water.state, "normal"); // age does not change the level
  assert.equal(run("0.8m", { age: 4 }).level, "normal"); // noted in text, background unchanged
  assert.equal(run("2.95m", { age: 4 }).level, "red"); // an old high reading keeps alerting
  assert.equal(run("0.8m", { water: { found: false } }).water.state, "unknown");
  assert.equal(run("0.8m", { water: { chart: null } }).water.state, "unknown");
});

test("tempColor runs from dark blue through yellow to red and clamps at both ends", () => {
  const blue = "oklch(0.38 0.15 262)", yellow = "oklch(0.6 0.123 85)", red = "oklch(0.55 0.21 28)";
  assert.equal(tempColor(13), blue);
  assert.equal(tempColor(-5), blue);
  assert.equal(tempColor(21.5), yellow);
  assert.equal(tempColor(30), red);
  assert.equal(tempColor(41), red);
  const hues = Array.from({ length: 18 }, (_, i) => Number(tempColor(13 + i).match(/([\d.]+)\)$/)[1]));
  assert.ok(hues.every((h, i) => i === 0 || h < hues[i - 1])); // no jumps back
});

test("index.html reloads until app.js has started, but not while the site is down", async () => {
  const read = (file) => readFile(new URL(`../docs/${file}`, import.meta.url), "utf-8");
  const script = (await read("index.html")).match(/<script>([\s\S]*?)<\/script>/)[1];
  const run = async (started, fetch) => {
    let check, reloads = 0, stopped = false;
    new Function("window", "location", "fetch", "setInterval", "clearInterval", script)(
      { dashboardStarted: started },
      { href: "https://example.test/", reload: () => { reloads += 1; } },
      fetch,
      (callback) => { check = callback; return 1; },
      () => { stopped = true; },
    );
    await check();
    return { reloads, stopped };
  };

  assert.deepEqual(await run(undefined, async () => ({ ok: true })), { reloads: 1, stopped: false });
  assert.deepEqual(await run(undefined, async () => ({ ok: false })), { reloads: 0, stopped: false });
  assert.deepEqual(await run(undefined, async () => { throw new Error("offline"); }), { reloads: 0, stopped: false });
  assert.deepEqual(await run(true, async () => ({ ok: true })), { reloads: 0, stopped: true });
  assert.match(await read("app.js"), /^window\.dashboardStarted = true;/m);
});

test("app.js reloads the page when index.html lacks an element, but not while the site is down", async () => {
  const source = await readFile(new URL("../docs/app.js", import.meta.url), "utf-8");
  const body = source.match(/const HTML_RETRY_MS[\s\S]*?\nconst \$ = [\s\S]*?\n\};/)[0];
  let check, timers = 0, reloads = 0, answer = { ok: false };
  const $ = new Function("document", "location", "fetch", "setInterval", `${body}\nreturn $;`)(
    { getElementById: (id) => (id === "here" ? { id } : null) },
    { href: "https://example.test/", reload: () => { reloads += 1; } },
    async () => answer,
    (callback) => { check = callback; timers += 1; return 1; },
  );
  assert.equal($("here").id, "here");
  assert.equal(timers, 0);
  assert.throws(() => $("gone"), /no #gone/);
  assert.throws(() => $("gone"), /no #gone/);
  assert.equal(timers, 1);
  await check();
  assert.equal(reloads, 0);
  answer = { ok: true };
  await check();
  assert.equal(reloads, 1);
});

test("index.html has every element app.js asks for, so that it never reloads for a typing error", async () => {
  const read = (file) => readFile(new URL(`../docs/${file}`, import.meta.url), "utf-8");
  const [source, html] = [await read("app.js"), await read("index.html")];
  const ids = [...source.matchAll(/(?:\$|\btext|\brenderTemp|\brenderTime)\("(\w+)"/g)].map((match) => match[1]);
  assert.ok(ids.includes("clockSun") && ids.length > 40);
  assert.deepEqual([...new Set(ids)].filter((id) => !html.includes(`id="${id}"`)), []);
});

test("warningsLate is true when warnings exist but checkedAt is missing or invalid", async () => {
  const source = await readFile(new URL("../docs/app.js", import.meta.url), "utf-8");
  const body = source.match(/\nfunction dataHealth\(now\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(body);
  const make = new Function("data", "quakes", `
    const STALE_MS = 3 * 3600_000;
    const QUAKE_LATE_MS = 30 * 60_000;
    const WEATHER_LATE_MS = 3 * 3600_000;
    const FORECAST_LATE_MS = 3 * 3600_000;
    const WARNINGS_LATE_MS = 40 * 60_000;
    ${body}
    return dataHealth;
  `);
  const now = Date.parse("2026-12-31T02:00:00Z");
  const health = (warnings) => make(
    { generatedAt: new Date(now).toISOString(), warnings },
    { checkedAt: new Date(now).toISOString() },
  )(now);
  assert.equal(health({ items: [], checkedAt: new Date(now).toISOString() }).warningsLate, false);
  assert.equal(health({ items: [], checkedAt: new Date(now - 39 * 60_000).toISOString() }).warningsLate, false);
  assert.equal(health({ items: [], checkedAt: new Date(now - 41 * 60_000).toISOString() }).warningsLate, true);
  assert.equal(health({ items: [] }).warningsLate, true);
  assert.equal(health({ items: [], checkedAt: "bad" }).warningsLate, true);
  assert.equal(health({ items: [], checkedAt: null }).warningsLate, true);
  assert.equal(health(undefined).warningsLate, false);
});

test("the alert detail marks backup warnings at the end, after every reading", async () => {
  const source = await readFile(new URL("../docs/app.js", import.meta.url), "utf-8");
  assert.match(source, /detail = \[\.\.\.detail, backupNote\]\.filter\(Boolean\)/);
  assert.match(source, /const backupNote = alert\.warnings\.some\(\(w\) => w\.backup\) \? "特報為備援資料" : ""/);
});

const quakePath = "/V8/C/E/EQ/EQ115083-1221-172337.html"; // 2026-12-21 17:23:37 in Taipei
const quakePage = (stations, county = "2級") => `
  <meta property="og:image" content="https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png" />
  <h3 class="yellow-dot-title">第 083 號顯著有感地震報告</h3>
  <span>即在花蓮縣政府北北東方  33.1  公里 ，位於花蓮縣近海</span>
  <li><i></i>地震深度：14.9公里</li><li><i></i>芮氏規模：4.1</li>
  <a href="#c">桃園市地區最大震度 ${county}</a>
  ${stations.map(([name, level]) => `<span class="span_location" title="站碼：X">${name} ${level}</span>`).join("")}`;

test("earthquake list and report pages are parsed, and a changed format is an error", () => {
  assert.deepEqual(parseQuakeList(`<a href="${quakePath}"></a><a href="${quakePath}"></a>`), [{
    id: "2026-12-21T09:23:37.000Z",
    originAt: "2026-12-21T09:23:37.000Z",
    url: `https://www.cwa.gov.tw${quakePath}`,
  }]);
  assert.deepEqual(parseQuakeReport(quakePage([["三光", "5強"], ["中壢", "4級"], ["中壢", "5弱"]], "5強")), {
    title: "第 083 號顯著有感地震報告",
    intensity: "5弱",
    countyIntensity: "5強",
    magnitude: "4.1",
    depthKm: "14.9",
    location: "花蓮縣近海",
    imageUrl: "https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png",
  });
  assert.equal(parseQuakeReport(quakePage([["中壢", "5弱"], ["中壢", "5強"]])).intensity, "5強");
  assert.equal(parseQuakeReport(quakePage([["三光", "4級"]])).intensity, null);
  assert.throws(() => parseQuakeList("<html></html>"), /格式改變/);
  assert.throws(() => parseQuakeReport("<html></html>"), /格式改變/);
});

test("getQuakes keeps a local earthquake for two hours from when it was first seen", async (t) => {
  const origin = Date.parse("2026-12-21T09:23:37Z");
  const minutes = (m) => origin + m * 60_000;
  let time = 0; // moves fetchText's cache on between runs
  t.mock.method(Date, "now", () => origin + (time += 3600_000));
  t.mock.method(console, "error", () => {});
  let report = quakePage([["中壢", "2級"]]);
  t.mock.method(globalThis, "fetch", async (url) =>
    url.endsWith("EQ_ROW.html") ? new Response(`<a href="${quakePath}">`)
    : report ? new Response(report)
    : new Response("", { status: 503 }));

  const first = await getQuakes(null, minutes(6));
  assert.equal(first.items[0].intensity, "2級");
  assert.equal(first.items[0].until, new Date(minutes(126)).toISOString());

  report = quakePage([["中壢", "3級"]]); // revised: new intensity, same end
  const revised = await getQuakes(first, minutes(11));
  assert.equal(revised.items[0].intensity, "3級");
  assert.equal(revised.items[0].until, first.items[0].until);

  report = null; // unreadable: kept, and checkedAt shows the check did not succeed
  const failed = await getQuakes(revised, minutes(16));
  assert.equal(failed.items.length, 1);
  assert.equal(failed.checkedAt, revised.checkedAt);

  report = quakePage([["中壢", "3級"]]);
  assert.equal((await getQuakes(revised, minutes(125))).items.length, 1);
  assert.equal((await getQuakes(revised, minutes(127))).items.length, 0);
  assert.equal((await getQuakes(null, minutes(121))).items.length, 0); // seen too late

  const shown = async (level) => {
    report = quakePage([["三光", "4級"], ["中壢", level]]);
    return (await getQuakes(null, minutes(6))).items.length;
  };
  assert.deepEqual([await shown("1級"), await shown("2級"), await shown("5弱"), await shown("7級")], [0, 1, 1, 1]);
  report = quakePage([["中壢", "1級"]]);
  assert.equal((await getQuakes(revised, minutes(16))).items.length, 0); // revised down

  report = quakePage([["三光", "4級"]]);
  assert.equal((await getQuakes(null, minutes(6))).items.length, 0); // not felt in 中壢
});

test("an earthquake turns the dashboard severe until it ends or is closed", () => {
  const now = Date.parse("2026-12-21T10:00:00Z");
  const quakes = { items: [{ id: "a", until: "2026-12-21T11:30:00Z", scope: "中壢震度", level: "3級", magnitude: "4.1", location: "花蓮縣近海" }] };
  const level = (closed, at) => evaluateAlert({}, at, activeQuakes(quakes, closed, at)).level;
  assert.equal(level([], now), "severe");
  assert.equal(level(["a"], now), "unknown");
  assert.equal(level([], Date.parse("2026-12-21T11:31:00Z")), "unknown");
  assert.deepEqual(activeQuakes(null), []);
});

test("the earthquake trigger is the one configured in wrangler.jsonc", async () => {
  const config = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf-8");
  assert.ok(config.includes(`"${QUAKE_CRON}"`));
  // The Workers runtime refuses to start if the entry module exports a plain value.
  assert.deepEqual(Object.keys(worker), ["default"]);
});

test("an earthquake counts from 2 in 中壢 or 3 anywhere in 桃園市", () => {
  const scope = (intensity, countyIntensity) => {
    const hit = quakeTrigger({ intensity, countyIntensity });
    return hit && `${hit.scope} ${hit.level}`;
  };
  assert.equal(scope("2級", "2級"), "中壢震度 2級");
  assert.equal(scope("2級", "4級"), "中壢震度 2級");
  assert.equal(scope("1級", "3級"), "桃園市最大震度 3級");
  assert.equal(scope(null, "5弱"), "桃園市最大震度 5弱"); // station missing from the report
  assert.equal(scope("1級", "2級"), null);
  assert.equal(scope(null, "2級"), null); // report 082 of 2026-12-02
  assert.equal(scope(null, null), null);
});

// ---- Strongest-first and backup quake sources -----------------------------

const SCWEB_083_ID = "2026122117233741083";
const SCWEB_083_URL = `${SCWEB_DETAIL_BASE}${SCWEB_083_ID}`;
const NCDR_CAP_URL =
  "https://alerts.ncdr.nat.gov.tw/Capstorage/CWA/2026/Earthquake/CWA-EQ115083-2026-1221-172337.cap";
const NCDR_FEED_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>CWA-EQ115083-2026-1221-172337</id><link rel="alternate" href="${NCDR_CAP_URL}" /></entry></feed>`;

const scwebList = (ids) => ids.map((id) => `<a href="/zh-tw/earthquake/details/${id}">地震</a>`).join("");
const scwebPage = ({
  no = "083",
  depth = "14.9",
  magnitude = "4.1",
  place = "花蓮縣近海",
  county = "4 級",
  stations = [["中壢", "4 級"]],
} = {}) => `
  <span class="title eqResultBoxHead">第${no}號</span>
  <span class="title">地震深度：</span>
  <div class="text">${depth} 公里</div>
  <span class="title">芮氏規模：</span>
  <div class="text">${magnitude}</div>
  <span class="title">相對位置：</span>
  <div class="text">宜蘭縣政府東南東方 25.6 公里 (位於${place})</div>
  <a href="javascript:" class="eqResultLevelOpen">桃園市地區最大震度 ${county}</a>
  <ul class="BulSet eqResultLevelList">
    ${stations.map(([name, level]) => `<li>${name} ${level}</li>`).join("")}
  </ul>`;

const ncdrCap = (countyLevel = "4級") => `<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>CWA-EQ115083-2026-1221-172337</identifier>
  <info>
    <headline>地震報告</headline>
    <parameter><valueName>EventOriginTime</valueName><value>2026-12-21T17:23:37+08:00</value></parameter>
    <parameter><valueName>EventMagnitudeDescription</valueName><value>芮氏規模4.1</value></parameter>
    <parameter><valueName>EventDepth</valueName><value>14.9公里</value></parameter>
    <parameter><valueName>EventLocationName</valueName><value>花蓮縣近海</value></parameter>
    <parameter><valueName>LocalMaxIntensity</valueName><value>4級;"宜蘭縣";Taiwan_Geocode_103;10002;;;"CAP-EQ:1.0"</value></parameter>
    <parameter><valueName>LocalMaxIntensity</valueName><value>${countyLevel};"桃園市";Taiwan_Geocode_103;68000;;;"CAP-EQ:1.0"</value></parameter>
    <resource>
      <resourceDesc>地震報告圖</resourceDesc>
      <mimeType>image/png</mimeType>
      <uri>https://scweb.cwa.gov.tw/webdata/OLDEQ/202612/${SCWEB_083_ID}_H.png</uri>
    </resource>
  </info>
</alert>`;

let fakeNow = 0;
function mockFetch(t, handler) {
  clearFetchCache();
  t.mock.method(Date, "now", () => (fakeNow += 3600_000));
  t.mock.method(console, "error", () => {});
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    return handler(String(url));
  });
  return calls;
}

test("activeQuakes orders by strongest level, then station, then newest", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  const until = new Date(now + 3600_000).toISOString();
  const q = (id, intensity, countyIntensity, minutesAgo) => ({
    id,
    originAt: new Date(now - minutesAgo * 60_000).toISOString(),
    until,
    intensity,
    countyIntensity,
  });
  const ids = (items) => activeQuakes({ items }, [], now).map((item) => item.id);

  assert.deepEqual(ids([q("weak", "5弱", "5弱", 1), q("strong-county", "1級", "5強", 30)]),
    ["strong-county", "weak"]);
  assert.deepEqual(ids([q("station-strong", "5強", "5強", 30), q("county-only", "5弱", "5強", 1)]),
    ["station-strong", "county-only"]);
  assert.deepEqual(ids([q("main", "5弱", "5弱", 20), q("after", "2級", "2級", 1)]),
    ["main", "after"]);
  assert.deepEqual(ids([q("older", "3級", "4級", 30), q("newer", "3級", "4級", 1)]),
    ["newer", "older"]);
  assert.deepEqual(ids([q("missing", null, null, 1), q("one", "1級", "1級", 30)]),
    ["one", "missing"]);
  assert.deepEqual(ids([q("missing-station", null, "3級", 30), q("two", "2級", "2級", 1)]),
    ["missing-station", "two"]);
  assert.equal(intensityRank(null), -1);
  assert.ok(intensityRank("5弱") < intensityRank("5強"));
});

test("quakeMoreText describes the newest quake when the shown one is older", () => {
  const until = "2026-12-30T02:00:00.000Z";
  const item = (id, originAt, scope, level, magnitude) => ({
    id, originAt, until, scope, level, magnitude,
  });
  const strong = item("strong", "2026-12-21T09:23:37.000Z", "中壢震度", "5弱", "6.2");
  const newest = item("newest", "2026-12-21T09:40:00.000Z", "桃園市最大震度", "3級", "4.5");
  const third = item("third", "2026-12-21T09:10:00.000Z", "中壢震度", "2級", "4.1");

  assert.equal(quakeMoreText([]), "");
  assert.equal(quakeMoreText([strong]), "");
  assert.equal(quakeMoreText([strong, newest]),
    "最新一起：17:40 桃園市最大震度 3級（規模 4.5）");
  assert.equal(quakeMoreText([strong, newest, third]),
    "最新一起：17:40 桃園市最大震度 3級（規模 4.5），2 小時內共 3 起");
  assert.equal(quakeMoreText([newest, strong]), "2 小時內另有 1 起達警報標準的地震");
  assert.equal(quakeMoreText([newest, strong, third]), "2 小時內另有 2 起達警報標準的地震");
});

test("scweb list and detail pages use the same quake id and report fields", () => {
  assert.deepEqual(
    parseScwebList(`<a href="/zh-tw/earthquake/details/${SCWEB_083_ID}">a</a>
      <a href="/zh-tw/earthquake/details/2026123000091437">b</a>`),
    [
      {
        id: "2026-12-21T09:23:37.000Z",
        originAt: "2026-12-21T09:23:37.000Z",
        url: SCWEB_083_URL,
      },
      {
        id: "2026-12-29T16:09:14.000Z",
        originAt: "2026-12-29T16:09:14.000Z",
        url: `${SCWEB_DETAIL_BASE}2026123000091437`,
      },
    ],
  );
  assert.throws(() => parseScwebList("<html></html>"), /格式改變/);

  assert.deepEqual(parseScwebReport(scwebPage({
    no: "156",
    depth: "67.7",
    magnitude: "7.0",
    place: "臺灣東部海域",
    county: "4 級",
    stations: [["大溪", "4 級"], ["中壢", "4 級"]],
  }), "2026122723055670156"), {
    title: "第 156 號地震報告",
    intensity: "4級",
    countyIntensity: "4級",
    magnitude: "7.0",
    depthKm: "67.7",
    location: "臺灣東部海域",
    imageUrl: "https://scweb.cwa.gov.tw/webdata/OLDEQ/202612/2026122723055670156_H.png",
  });
  const strong = parseScwebReport(scwebPage({
    county: "5 弱",
    stations: [["中壢", "5 弱"]],
  }), SCWEB_083_ID);
  assert.equal(strong.intensity, "5弱");
  assert.equal(strong.countyIntensity, "5弱");
  assert.equal(parseScwebReport(scwebPage({ stations: [["大溪", "4 級"]] })).intensity, null);
  assert.throws(() => parseScwebReport("<html></html>"), /格式改變/);
});

test("NCDR feed and CAP parsers read the county intensity and picture", () => {
  assert.deepEqual(parseNcdrFeed(NCDR_FEED_XML), [{
    id: "2026-12-21T09:23:37.000Z",
    originAt: "2026-12-21T09:23:37.000Z",
    url: NCDR_CAP_URL,
  }]);
  assert.deepEqual(parseNcdrFeed(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`), []);
  assert.throws(() => parseNcdrFeed("<html></html>"), /格式改變/);

  assert.deepEqual(parseNcdrCap(ncdrCap("4級")), {
    id: "2026-12-21T09:23:37.000Z",
    originAt: "2026-12-21T09:23:37.000Z",
    title: "地震報告",
    intensity: null,
    countyIntensity: "4級",
    magnitude: "4.1",
    depthKm: "14.9",
    location: "花蓮縣近海",
    imageUrl: `https://scweb.cwa.gov.tw/webdata/OLDEQ/202612/${SCWEB_083_ID}_H.png`,
  });
  assert.equal(parseNcdrCap(ncdrCap("2級")).countyIntensity, "2級");
  assert.throws(() => parseNcdrCap("<alert></alert>"), /格式改變/);
});

test("scweb and NCDR parsers still give intensities when depth and place are missing", () => {
  const scweb = parseScwebReport(`
    <span class="title">芮氏規模：</span>
    <div class="text">4.1</div>
    <a href="javascript:" class="eqResultLevelOpen">桃園市地區最大震度 4 級</a>
    <ul><li>中壢 4 級</li></ul>
  `, SCWEB_083_ID);
  assert.equal(scweb.magnitude, "4.1");
  assert.equal(scweb.intensity, "4級");
  assert.equal(scweb.countyIntensity, "4級");
  assert.equal(scweb.depthKm, null);
  assert.equal(scweb.location, null);

  const cap = parseNcdrCap(`<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
    <info>
      <parameter><valueName>EventOriginTime</valueName><value>2026-12-21T17:23:37+08:00</value></parameter>
      <parameter><valueName>EventMagnitudeDescription</valueName><value>芮氏規模4.1</value></parameter>
      <parameter><valueName>LocalMaxIntensity</valueName><value>4級;"桃園市";Taiwan_Geocode_103;68000;;;"CAP-EQ:1.0"</value></parameter>
    </info>
  </alert>`);
  assert.equal(cap.magnitude, "4.1");
  assert.equal(cap.countyIntensity, "4級");
  assert.equal(cap.depthKm, null);
  assert.equal(cap.location, null);
  assert.equal(cap.imageUrl, null);
});

const QUAKE_ORIGIN = Date.parse("2026-12-21T09:23:37Z");
const QUAKE_NOW = QUAKE_ORIGIN + 6 * 60_000;
const QUAKE_083 = "/V8/C/E/EQ/EQ115083-1221-172337.html";
const QUAKE_084 = "/V8/C/E/EQ/EQ115084-1221-172400.html";
const QUAKE_084_RAW = "2026122117240041084";
const SCWEB_084_URL = `${SCWEB_DETAIL_BASE}${QUAKE_084_RAW}`;

test("getQuakes uses scweb when the www list is 403", async (t) => {
  const calls = mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL) return new Response("", { status: 403 });
    if (url === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID]));
    if (url === SCWEB_083_URL)
      return new Response(scwebPage({ county: "2 級", stations: [["中壢", "2 級"]] }));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(null, QUAKE_NOW);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].source, "scweb");
  assert.equal(result.items[0].intensity, "2級");
  assert.equal(result.items[0].scope, "中壢震度");
  assert.equal(result.items[0].until, new Date(QUAKE_NOW + 2 * 3600_000).toISOString());
  assert.equal(result.checkedAt, new Date(QUAKE_NOW).toISOString());
  assert.ok(!calls.some((url) => url.startsWith("https://alerts.ncdr.nat.gov.tw")));
});

test("getQuakes uses scweb only for the one www report that failed", async (t) => {
  const calls = mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL) return new Response(`<a href="${QUAKE_083}"><a href="${QUAKE_084}">`);
    if (url.endsWith(QUAKE_083)) return new Response("", { status: 403 });
    if (url.endsWith(QUAKE_084)) return new Response(quakePage([["中壢", "3級"]], "4級"));
    if (url === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID, QUAKE_084_RAW]));
    if (url === SCWEB_083_URL)
      return new Response(scwebPage({ county: "2 級", stations: [["中壢", "2 級"]] }));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(null, QUAKE_NOW);
  assert.equal(result.items.length, 2);
  const bySource = new Map(result.items.map((item) => [item.source, item]));
  assert.equal(bySource.get("cwa").intensity, "3級");
  assert.equal(bySource.get("scweb").intensity, "2級");
  assert.equal(result.checkedAt, new Date(QUAKE_NOW).toISOString());
  assert.deepEqual(calls.filter((url) => url.startsWith(SCWEB_DETAIL_BASE)), [SCWEB_083_URL]);
  assert.ok(!calls.some((url) => url.startsWith("https://alerts.ncdr.nat.gov.tw")));
});

test("getQuakes does not request scweb when www is complete", async (t) => {
  const calls = mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL) return new Response(`<a href="${QUAKE_083}">`);
    if (url.endsWith(QUAKE_083)) return new Response(quakePage([["中壢", "2級"]]));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(null, QUAKE_NOW);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].source, "cwa");
  assert.equal(result.checkedAt, new Date(QUAKE_NOW).toISOString());
  assert.ok(!calls.includes(SCWEB_HOME_URL));
  assert.ok(!calls.some((url) => url.startsWith("https://alerts.ncdr.nat.gov.tw")));
});

test("getQuakes falls back to NCDR for 桃園 4級 but keeps checkedAt", async (t) => {
  const previous = { items: [], checkedAt: "2026-12-21T08:00:00.000Z" };
  mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL || url === SCWEB_HOME_URL)
      return new Response("", { status: 403 });
    if (url === NCDR_FEED_URL) return new Response(NCDR_FEED_XML);
    if (url === NCDR_CAP_URL) return new Response(ncdrCap("4級"));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(previous, QUAKE_NOW);
  assert.equal(result.items.length, 1);
  const [item] = result.items;
  assert.equal(item.source, "ncdr");
  assert.equal(item.intensity, null);
  assert.equal(item.countyIntensity, "4級");
  assert.equal(item.scope, "桃園市最大震度");
  assert.equal(item.level, "4級");
  assert.equal(result.checkedAt, previous.checkedAt);
  assert.equal(evaluateAlert({}, QUAKE_NOW, activeQuakes(result, [], QUAKE_NOW)).level, "severe");
});

test("getQuakes does not alert when NCDR only has 桃園 2級", async (t) => {
  const previous = { items: [], checkedAt: "2026-12-21T08:00:00.000Z" };
  mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL || url === SCWEB_HOME_URL)
      return new Response("", { status: 403 });
    if (url === NCDR_FEED_URL) return new Response(NCDR_FEED_XML);
    if (url === NCDR_CAP_URL) return new Response(ncdrCap("2級"));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(previous, QUAKE_NOW);
  assert.equal(result.items.length, 0);
  assert.equal(result.checkedAt, previous.checkedAt);
});

test("NCDR does not remove a stored quake when it has no station intensity", async (t) => {
  const id = new Date(QUAKE_ORIGIN).toISOString();
  const until = new Date(QUAKE_NOW + 3600_000).toISOString();
  const previous = {
    items: [{
      id,
      originAt: id,
      until,
      title: "第 083 號顯著有感地震報告",
      scope: "中壢震度",
      level: "2級",
      intensity: "2級",
      countyIntensity: "2級",
      magnitude: "4.1",
      depthKm: "14.9",
      location: "花蓮縣近海",
      imageUrl: "https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png",
      source: "cwa",
    }],
    checkedAt: "2026-12-21T08:00:00.000Z",
  };
  mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL || url === SCWEB_HOME_URL)
      return new Response("", { status: 403 });
    if (url === NCDR_FEED_URL) return new Response(NCDR_FEED_XML);
    if (url === NCDR_CAP_URL) return new Response(ncdrCap("2級"));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(previous, QUAKE_NOW);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].source, "cwa");
  assert.equal(result.items[0].intensity, "2級");
  assert.equal(result.items[0].until, until);
});

test("NCDR does not replace a stored cwa quake with station intensity", async (t) => {
  const id = new Date(QUAKE_ORIGIN).toISOString();
  const stored = {
    id,
    originAt: id,
    until: new Date(QUAKE_NOW + 3600_000).toISOString(),
    title: "第 083 號顯著有感地震報告",
    scope: "中壢震度",
    level: "4級",
    intensity: "4級",
    countyIntensity: "4級",
    magnitude: "4.1",
    depthKm: "14.9",
    location: "花蓮縣近海",
    imageUrl: "https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png",
    source: "cwa",
  };
  const previous = {
    items: [stored],
    checkedAt: "2026-12-21T08:00:00.000Z",
  };
  mockFetch(t, (url) => {
    if (url === CWA_QUAKE_LIST_URL || url === SCWEB_HOME_URL)
      return new Response("", { status: 403 });
    if (url === NCDR_FEED_URL) return new Response(NCDR_FEED_XML);
    if (url === NCDR_CAP_URL) return new Response(ncdrCap("4級"));
    return new Response("", { status: 500 });
  });

  const result = await getQuakes(previous, QUAKE_NOW);
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.items[0], stored);
});

test("getQuakes keeps unexpired stored quakes when all sources fail", async (t) => {
  const activeId = "2026-12-21T09:23:37.000Z";
  const expiredId = "2026-12-21T07:00:00.000Z";
  const previous = {
    items: [
      { id: activeId, originAt: activeId, until: new Date(QUAKE_NOW + 3600_000).toISOString(),
        scope: "中壢震度", level: "2級", intensity: "2級", magnitude: "4.1" },
      { id: expiredId, originAt: expiredId, until: new Date(QUAKE_NOW - 60_000).toISOString(),
        scope: "中壢震度", level: "2級", intensity: "2級", magnitude: "4.1", source: "cwa" },
    ],
    checkedAt: "2026-12-21T08:00:00.000Z",
  };
  mockFetch(t, () => new Response("", { status: 503 }));

  const result = await getQuakes(previous, QUAKE_NOW);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, activeId);
  assert.equal(result.items[0].source, "cwa");
  assert.equal(result.checkedAt, previous.checkedAt);
});

test("a stored quake keeps its until when a different source reads it again", async (t) => {
  const id = new Date(QUAKE_ORIGIN).toISOString();
  const until = new Date(QUAKE_NOW + 3600_000).toISOString();
  const previous = {
    items: [{
      id, originAt: id, until,
      title: "第 083 號顯著有感地震報告",
      scope: "中壢震度", level: "2級", intensity: "2級", countyIntensity: "2級",
      magnitude: "4.1", depthKm: "14.9", location: "花蓮縣近海",
      imageUrl: "https://www.cwa.gov.tw/Data/earthquake/img/EC1221172341083_H.png",
      source: "cwa",
    }],
    checkedAt: "2026-12-21T08:00:00.000Z",
  };
  let stage = "scweb";
  mockFetch(t, (url) => {
    if (stage === "scweb") {
      if (url === CWA_QUAKE_LIST_URL) return new Response("", { status: 403 });
      if (url === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID]));
      if (url === SCWEB_083_URL)
        return new Response(scwebPage({ county: "3 級", stations: [["中壢", "3 級"]] }));
    } else {
      if (url === CWA_QUAKE_LIST_URL || url === SCWEB_HOME_URL)
        return new Response("", { status: 403 });
      if (url === NCDR_FEED_URL) return new Response(NCDR_FEED_XML);
      if (url === NCDR_CAP_URL) return new Response(ncdrCap("4級"));
    }
    return new Response("", { status: 500 });
  });

  const viaScweb = await getQuakes(previous, QUAKE_NOW);
  assert.equal(viaScweb.items[0].source, "scweb");
  assert.equal(viaScweb.items[0].intensity, "3級");
  assert.equal(viaScweb.items[0].until, until);

  stage = "ncdr";
  const viaNcdr = await getQuakes(viaScweb, QUAKE_NOW);
  assert.deepEqual(viaNcdr.items[0], viaScweb.items[0]);

  const ncdrPrevious = {
    items: [{
      ...viaScweb.items[0],
      source: "ncdr",
      intensity: null,
      scope: "桃園市最大震度",
      level: "3級",
      countyIntensity: "3級",
    }],
    checkedAt: viaScweb.checkedAt,
  };
  const updated = await getQuakes(ncdrPrevious, QUAKE_NOW);
  assert.equal(updated.items[0].source, "ncdr");
  assert.equal(updated.items[0].countyIntensity, "4級");
  assert.equal(updated.items[0].until, until);
});

test("checkBackups waits 55 minutes before trying again", async (t) => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const old = {
    triedAt: new Date(now - 54 * 60_000).toISOString(),
    scweb: "2026-12-20T00:00:00.000Z",
    ncdr: "2026-12-20T01:00:00.000Z",
  };
  const calls = mockFetch(t, () => new Response("", { status: 503 }));
  const notDue = await checkBackups(old, now);
  assert.equal(notDue, old);
  assert.equal(calls.length, 0);
});

test("checkBackups records triedAt and keeps the last success time after failures", async (t) => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const old = {
    triedAt: new Date(now - 56 * 60_000).toISOString(),
    scweb: "2026-12-20T00:00:00.000Z",
    ncdr: "2026-12-20T01:00:00.000Z",
  };
  let mode = "both-fail";
  mockFetch(t, (url) => {
    if (mode === "both-fail") return new Response("", { status: 503 });
    if (url === SCWEB_HOME_URL && mode === "mixed") return new Response("", { status: 503 });
    if (url === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID]));
    if (url === NCDR_FEED_URL) return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
    return new Response("", { status: 500 });
  });

  const failed = await checkBackups(old, now);
  assert.deepEqual(failed, {
    triedAt: new Date(now).toISOString(),
    scweb: old.scweb,
    ncdr: old.ncdr,
  });

  clearFetchCache();
  mode = "mixed";
  const mixed = await checkBackups(old, now);
  assert.deepEqual(mixed, {
    triedAt: new Date(now).toISOString(),
    scweb: old.scweb,
    ncdr: new Date(now).toISOString(),
  });

  clearFetchCache();
  mode = "ok";
  const bothOk = await checkBackups(old, now);
  assert.deepEqual(bothOk, {
    triedAt: new Date(now).toISOString(),
    scweb: new Date(now).toISOString(),
    ncdr: new Date(now).toISOString(),
  });
});

function fakeKv(initial = {}) {
  const kv = {
    store: new Map(Object.entries(initial)),
    metadata: new Map(),
    puts: [],
    failPutKey: null,
    failGetKey: null,
    async get(key, type) {
      if (key === kv.failGetKey) throw new Error(`read ${key} failed`);
      const value = kv.store.get(key);
      if (value == null) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value, options) {
      kv.puts.push(key);
      if (key === kv.failPutKey) throw new Error(`write ${key} failed`);
      kv.store.set(key, value);
      kv.metadata.set(key, options?.metadata ?? null);
    },
    async getWithMetadata(key, type) {
      return { value: await kv.get(key, type), metadata: kv.metadata.get(key) ?? null };
    },
  };
  return kv;
}

test("checkQuakes writes each KV key once and isolates backup health failures", async (t) => {
  clearFetchCache();
  let now = Date.parse("2026-12-21T09:30:00Z");
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url) => {
    const link = String(url);
    if (link === CWA_QUAKE_LIST_URL) return new Response(`<a href="${QUAKE_083}">`);
    if (link.endsWith(QUAKE_083)) return new Response(quakePage([["中壢", "2級"]]));
    if (link === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID]));
    if (link === NCDR_FEED_URL) return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
    return new Response("", { status: 500 });
  });

  const kv = fakeKv();
  const env = { DATA: kv };
  await worker.default.scheduled({ cron: QUAKE_CRON }, env);
  assert.deepEqual(kv.puts, ["quakes.json", "quake-backups.json"]);
  const storedQuakes = JSON.parse(kv.store.get("quakes.json"));
  assert.ok(!("backups" in storedQuakes));
  assert.equal(storedQuakes.items[0].source, "cwa");
  const health = {
    triedAt: new Date(now).toISOString(),
    scweb: new Date(now).toISOString(),
    ncdr: new Date(now).toISOString(),
  };
  assert.deepEqual(JSON.parse(kv.store.get("quake-backups.json")), health);

  const response = await worker.default.fetch(
    new Request("https://example.test/data/quake-backups.json"), env, {},
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), health);
  const missing = await worker.default.fetch(
    new Request("https://example.test/data/quake-backups.json"), { DATA: fakeKv() }, {},
  );
  assert.equal(missing.status, 404);

  kv.puts.length = 0;
  now += 5 * 60_000;
  await worker.default.scheduled({ cron: QUAKE_CRON }, env);
  assert.deepEqual(kv.puts, []); // the same earthquakes: only checkedAt is new
  now += 10 * 60_000;
  await worker.default.scheduled({ cron: QUAKE_CRON }, env);
  assert.deepEqual(kv.puts, ["quakes.json"]); // renewed before the page calls it late
  assert.equal(JSON.parse(kv.store.get("quakes.json")).checkedAt, new Date(now).toISOString());

  kv.puts.length = 0;
  kv.failPutKey = "quake-backups.json";
  now += 56 * 60_000;
  await assert.doesNotReject(worker.default.scheduled({ cron: QUAKE_CRON }, env));
  assert.deepEqual(kv.puts, ["quakes.json", "quake-backups.json"]);

  const readFailKv = fakeKv();
  readFailKv.failGetKey = "quake-backups.json";
  await assert.doesNotReject(worker.default.scheduled({ cron: QUAKE_CRON }, { DATA: readFailKv }));
  assert.deepEqual(readFailKv.puts, ["quakes.json"]);
});

// ---- Power and reservoir ---------------------------------------------------

const POWER_RECORD = `{"success":"true","result":{"resource_id":"-"},"records":[{"curr_load":"2983.0","curr_util_rate":"71"},{"fore_maxi_sply_capacity":"3834.5","fore_peak_dema_load":"3190.0","fore_peak_resv_capacity":"644.5","fore_peak_resv_rate":"20.20","fore_peak_resv_indicator":"G","fore_peak_hour_range":"13:00-16:00","publish_time":"115.12.30(三)12:00"},{"yday_date":"115.12.29"},{"real_hr_maxi_sply_capacity":"4147.7","real_hr_peak_time":"2026.12.30 06:26"}]}`;

const RESERVOIR_HOURLY = [
  { reservoiridentifier: "10201", observationtime: "2026-12-30T10:00:00", waterlevel: "244.90", effectivewaterstoragecapacity: "20500.00" },
  { reservoiridentifier: "10201", observationtime: "2026-12-30T11:00:00", waterlevel: "245.01", effectivewaterstoragecapacity: "20534.69" },
  { reservoiridentifier: "10201", observationtime: "2026-12-30T00:00:00", waterlevel: "244.98", effectivewaterstoragecapacity: "20490.00" },
  { reservoiridentifier: "10202", observationtime: "2026-12-30T12:00:00", waterlevel: "300.00", effectivewaterstoragecapacity: "99999.00" },
  { reservoiridentifier: "10201", observationtime: "2026-12-30T12:00:00", waterlevel: "246.00", effectivewaterstoragecapacity: "" },
];
const RESERVOIR_DAILY = [
  { reservoiridentifier: "10201", reservoirname: "石門水庫", capacity: "20526.0", nwlmax: "245.0" },
];

test("parsePower reads each field by name and parses the ROC publish time", () => {
  const expected = {
    load: 2983,
    usagePercent: 71,
    peakLoad: 3190,
    reserve: 644.5,
    reservePercent: 20.2,
    publishedAt: "2026-12-30T04:00:00.000Z",
    source: POWER_URL,
  };
  assert.deepEqual(parsePower(JSON.parse(POWER_RECORD)), expected);
  const reordered = JSON.parse(POWER_RECORD);
  reordered.records.reverse();
  assert.deepEqual(parsePower(reordered), expected);
});

test("parsePower treats blank and dash as missing and rejects missing required fields", () => {
  const json = JSON.parse(POWER_RECORD);
  json.records[1] = {
    ...json.records[1],
    fore_peak_dema_load: "-",
    fore_peak_resv_capacity: "",
    fore_peak_resv_rate: "-",
  };
  const parsed = parsePower(json);
  assert.equal(parsed.peakLoad, null);
  assert.equal(parsed.reserve, null);
  assert.equal(parsed.reservePercent, null);

  for (const [field, value] of [["curr_load", "-"], ["curr_util_rate", ""], ["publish_time", "-"]]) {
    const copy = JSON.parse(POWER_RECORD);
    const target = field === "publish_time" ? copy.records[1] : copy.records[0];
    target[field] = value;
    assert.throws(() => parsePower(copy));
  }
});

test("parseReservoir picks the newest complete record for 10201 and computes today's change", () => {
  assert.deepEqual(parseReservoir(RESERVOIR_HOURLY, RESERVOIR_DAILY), {
    name: "石門水庫",
    levelM: 245.01,
    fullLevelM: 245.0,
    storage: 20534.69,
    capacity: 20526.0,
    percent: 100,
    changeTodayM: 0.03,
    observedAt: "2026-12-30T03:00:00.000Z",
    source: RESERVOIR_HOURLY_URL,
  });

  const noMidnight = RESERVOIR_HOURLY.filter((row) => !row.observationtime.endsWith("T00:00:00"));
  assert.equal(parseReservoir(noMidnight, RESERVOIR_DAILY).changeTodayM, null);
  assert.throws(() => parseReservoir([], RESERVOIR_DAILY));
});

test("parseReservoir falls back to the recorded daily constants and rounds percent", () => {
  const hourly = [
    { reservoiridentifier: "10201", observationtime: "2026-12-30T00:00:00", waterlevel: "244.00", effectivewaterstoragecapacity: "10200.00" },
    { reservoiridentifier: "10201", observationtime: "2026-12-30T01:00:00", waterlevel: "244.10", effectivewaterstoragecapacity: "10263.00" },
  ];
  const parsed = parseReservoir(hourly, null);
  assert.equal(parsed.name, "石門水庫");
  assert.equal(parsed.capacity, 20526.0);
  assert.equal(parsed.fullLevelM, 245.0);
  assert.equal(parsed.percent, 50);
  assert.equal(parsed.changeTodayM, 0.1);
});

test("evaluatePower uses the official thresholds, worst rule and staleness", () => {
  const now = Date.parse("2026-12-30T05:00:00Z");
  const at = new Date(now - 60_000).toISOString();
  const power = (reserve, reservePercent, extra = {}) => ({ reserve, reservePercent, publishedAt: at, ...extra });

  assert.equal(evaluatePower(power(500, 10), now).state, "normal");
  assert.equal(evaluatePower(power(500, 9.99), now).state, "yellow");
  assert.equal(evaluatePower(power(500, 6), now).state, "orange");
  assert.equal(evaluatePower(power(500, 5.99), now).state, "orange");
  assert.equal(evaluatePower(power(90, 20), now).state, "red");
  assert.equal(evaluatePower(power(50, 20), now).state, "black");
  assert.equal(evaluatePower(power(90.01, 9), now).state, "yellow");
  assert.equal(evaluatePower(power(50.01, 20), now).state, "red");
  assert.equal(evaluatePower(power(null, 12), now).state, "normal");
  assert.equal(evaluatePower(power(80, null), now).state, "red");
  assert.deepEqual(evaluatePower(null, now), { state: "unknown", reserve: null, reservePercent: null });
  assert.equal(evaluatePower(power(null, null), now).state, "unknown");

  const fresh = evaluatePower(power(500, 20, { publishedAt: new Date(now - 3 * 3600_000).toISOString() }), now);
  assert.equal(fresh.state, "normal");
  assert.equal(fresh.reserve, 500);
  assert.equal(fresh.reservePercent, 20);
  assert.equal(evaluatePower(power(500, 20, { publishedAt: new Date(now - 3 * 3600_000 - 1).toISOString() }), now).state, "unknown");
});

test("evaluateAlert maps each power state to the dashboard level", () => {
  const now = Date.parse("2026-12-30T05:00:00Z");
  const at = new Date(now - 60_000).toISOString();
  const slots = [{ start: new Date(now - 3600_000).toISOString(), end: new Date(now + 6 * 3600_000).toISOString(), pop: 10 }];
  const run = (power, extra = {}) => evaluateAlert({
    weather: { rainSlots: slots },
    warnings: { items: [] },
    power,
    ...extra,
  }, now);
  const power = (reserve, reservePercent, extra = {}) => ({ reserve, reservePercent, publishedAt: at, ...extra });

  assert.equal(run(power(500, 20)).level, "normal");
  assert.equal(run(power(500, 8)).level, "yellow");
  assert.equal(run(power(500, 5)).level, "yellow");
  assert.equal(run(power(80, 20)).level, "red");
  assert.equal(run(power(40, 20)).level, "red");
  assert.equal(run(null).level, "normal");
  assert.equal(run(null).power.state, "unknown");
  assert.equal(run(power(500, 8, { publishedAt: new Date(now - 4 * 3600_000).toISOString() })).level, "normal");

  const severe = { name: "豪雨特報", severe: true, validTo: new Date(now + 3600_000).toISOString() };
  assert.equal(run(power(40, 20), { warnings: { items: [severe] } }).level, "severe");
  assert.equal(run(power(40, 20), { reservoir: { percent: 1 } }).level, "red");
  assert.equal(run(power(500, 20), { reservoir: { percent: 1 } }).level, "normal");
});

test("powerColor and reservoirColor interpolate in OKLCH and clamp at both ends", () => {
  const red = "oklch(0.55 0.21 28)";
  const yellow = "oklch(0.74 0.155 82)";
  const green = "oklch(0.56 0.135 152)";
  assert.equal(powerColor(80), green);
  assert.equal(powerColor(0), green);
  assert.equal(powerColor(91), yellow);
  assert.equal(powerColor(95), red);
  assert.equal(powerColor(120), red);
  assert.equal(reservoirColor(0), red);
  assert.equal(reservoirColor(50), yellow);
  assert.equal(reservoirColor(100), green);
  assert.equal(reservoirColor(150), green);
  assert.notEqual(powerColor(85.5), green);
  assert.notEqual(reservoirColor(25), red);
});

test("worker stores power with the earthquakes at UTC minute 5 and not at minute 10", async (t) => {
  clearFetchCache();
  t.mock.method(Date, "now", () => QUAKE_NOW);
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const link = String(url);
    calls.push(link);
    if (link === POWER_URL) return new Response(POWER_RECORD);
    if (link === CWA_QUAKE_LIST_URL) return new Response(`<a href="${QUAKE_083}">`);
    if (link.endsWith(QUAKE_083)) return new Response(quakePage([["中壢", "2級"]]));
    if (link === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID]));
    if (link === NCDR_FEED_URL) return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
    return new Response("", { status: 500 });
  });

  const env = { DATA: fakeKv() };
  await worker.default.scheduled({ cron: QUAKE_CRON, scheduledTime: Date.parse("2026-12-30T04:05:00Z") }, env);
  assert.deepEqual(env.DATA.puts, ["quakes.json", "quake-backups.json"]); // one write for both
  assert.ok(calls.includes(POWER_URL));
  assert.equal(JSON.parse(env.DATA.store.get("quakes.json")).power.load, 2983);

  // Pages from before the change still ask for power.json.
  const response = await worker.default.fetch(new Request("https://example.test/data/power.json"), env, {});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal((await response.json()).usagePercent, 71);

  calls.length = 0;
  const env2 = { DATA: fakeKv() };
  clearFetchCache();
  await worker.default.scheduled({ cron: QUAKE_CRON, scheduledTime: Date.parse("2026-12-30T04:10:00Z") }, env2);
  assert.ok(env2.DATA.puts.includes("quakes.json"));
  assert.ok(!env2.DATA.puts.includes("power.json"));
  assert.ok(!calls.includes(POWER_URL));

  // Until the first run with power data, the old key answers.
  const before = { DATA: fakeKv({ "quakes.json": `{"items":[]}`, "power.json": `{"load":1}` }) };
  const old = await worker.default.fetch(new Request("https://example.test/data/power.json"), before, {});
  assert.deepEqual(await old.json(), { load: 1 });

  const missing = await worker.default.fetch(new Request("https://example.test/data/power.json"), { DATA: fakeKv() }, {});
  assert.equal(missing.status, 404);
});

test("worker isolates power and quake failures and keeps the stored power", async (t) => {
  clearFetchCache();
  t.mock.method(Date, "now", () => QUAKE_NOW);
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  let powerFails = true;
  let quakesFail = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    const link = String(url);
    if (link === POWER_URL) return powerFails ? new Response("", { status: 503 }) : new Response(POWER_RECORD);
    if (quakesFail) return new Response("", { status: 503 });
    if (link === CWA_QUAKE_LIST_URL) return new Response(`<a href="${QUAKE_083}">`);
    if (link.endsWith(QUAKE_083)) return new Response(quakePage([["中壢", "2級"]]));
    if (link === SCWEB_HOME_URL) return new Response(scwebList([SCWEB_083_ID]));
    if (link === NCDR_FEED_URL) return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
    return new Response("", { status: 500 });
  });

  const power = { load: 1, usagePercent: 2, publishedAt: "2026-12-30T00:00:00.000Z" };
  const run = { cron: QUAKE_CRON, scheduledTime: Date.parse("2026-12-30T04:05:00Z") };
  const env = { DATA: fakeKv({ "quakes.json": JSON.stringify({ items: [], checkedAt: null, power }) }) };
  await worker.default.scheduled(run, env);
  const stored = JSON.parse(env.DATA.store.get("quakes.json"));
  assert.equal(stored.items.length, 1);
  assert.deepEqual(stored.power, power);

  // The sources of the earthquakes fail: getQuakes keeps the list, and power is stored.
  clearFetchCache();
  powerFails = false;
  quakesFail = true;
  await worker.default.scheduled(run, env);
  const after = JSON.parse(env.DATA.store.get("quakes.json"));
  assert.deepEqual(after.items, stored.items);
  assert.equal(after.checkedAt, stored.checkedAt);
  assert.equal(after.power.load, 2983);

  // A KV failure fails the run, so that it shows in the log.
  clearFetchCache();
  const env2 = { DATA: fakeKv() };
  env2.DATA.failPutKey = "quakes.json";
  await assert.rejects(worker.default.scheduled(run, env2), /write quakes\.json failed/);
});

test("the page asks for the reservoir every six hours, and 15 minutes after a failure", async (t) => {
  t.mock.method(console, "warn", () => {});
  let now = Date.parse("2026-12-30T04:00:00Z");
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  let answer = "cut";
  t.mock.method(globalThis, "fetch", async (url) => {
    const hourly = String(url) === RESERVOIR_HOURLY_URL;
    if (hourly) calls += 1;
    else assert.equal(String(url), RESERVOIR_DAILY_URL);
    if (answer === "cut") return new Response("[{"); // cut off, as seen live
    if (!hourly && answer === "no daily") return new Response("", { status: 520 });
    return new Response(JSON.stringify(hourly ? RESERVOIR_HOURLY : RESERVOIR_DAILY));
  });
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
  const after = (minutes) => {
    now += minutes * 60_000;
    return refreshReservoir(storage);
  };

  assert.equal(storedReservoir(storage), null);
  assert.equal(await after(0), null);
  assert.equal(await after(14), null);
  assert.equal(calls, 1);

  answer = "no daily";
  const good = await after(1);
  assert.equal(calls, 2);
  assert.equal(good.percent, 100);
  assert.deepEqual(storedReservoir(storage), good);

  await after(6 * 60 - 1);
  assert.equal(calls, 2);
  answer = "cut";
  assert.deepEqual(await after(1), good); // the last good value stays
  assert.equal(calls, 3);
  answer = "all";
  await Promise.all([after(15), after(0)]); // two polls, one request
  assert.equal(calls, 4);
});

const FORECAST_PAGE = `<th id="PC3_D1" headers="PC3_D">12/30<br>三</th><th id="PC3_D2" headers="PC3_D">12/31<br>四</th>
<tr><th id="PC3_T">溫度</th>
<td headers="PC3_T PC3_D1 PC3_D1H23"><span class="tem-C is-active">18</span><span class="tem-F is-hidden">64</span></td>
<td headers="PC3_T PC3_D2 PC3_D2H00"><span class="tem-C is-active">-1</span><span class="tem-F is-hidden">30</span></td></tr>
<tr><th id="PC3_AT">體感溫度</th>
<td headers="PC3_AT PC3_D1 PC3_D1H23"><span class="tem-C is-active">20</span><span class="tem-F is-hidden">68</span></td></tr>
<tr><td headers="PC3_Po PC3_D1 PC3_D1H23">20%</td></tr>`;

test("parseForecastTemps reads the temperature row only", () => {
  assert.deepEqual(parseForecastTemps(FORECAST_PAGE), [
    { date: "12/30", hour: "23:00", temperatureC: 18 },
    { date: "12/31", hour: "00:00", temperatureC: -1 },
  ]);
  assert.deepEqual(parseForecastTemps("<html></html>"), []);
});

const DATA_CRON = "2,4,12,14,22,24,30,32,34,42,44,52,54 * * * *";
const OPEN_DATA = `<DATA><STATION_ID>${TARGET_STATION_NO}</STATION_ID><STATION>新街橋</STATION>
<DATATIME>2026-12-30 22:20:00</DATATIME><WATERHEIGHT_M>0.74</WATERHEIGHT_M></DATA>`;

// The time as 氣象署 prints it. A reading over 3 hours old makes the town backup start.
const cwaTime = (hoursAgo = 0) => taipeiClock(new Date(Date.now() - hoursAgo * 3600_000)).slice(5, 16);

function mockSources(t, { openData = OPEN_DATA } = {}) {
  clearFetchCache();
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const link = String(url);
    calls.push(link);
    if (link.endsWith("_3hr_PC.html")) return new Response(FORECAST_PAGE);
    if (link === CWA_GT_URL)
      return new Response(`var GT_Time = {'C':'${cwaTime()}'};\nvar GT = {'M024':{'C_T':'19','RH':'90'}};`);
    if (link === WATER_OPENDATA_URL) return new Response(openData);
    if (link === CWA_WARN_CONTENT_URL) return new Response("var WarnAll = [];\nvar WarnContent = {};");
    if (link === CWA_WARN_TOWN_URL) return new Response("var WarnTown = {'6800200':[]};");
    if (link === POWER_URL) return new Response(POWER_RECORD);
    return new Response("", { status: 500 });
  });
  return calls;
}

test("the data cron asks one group of sources per run and merges the results", async (t) => {
  const calls = mockSources(t);
  const wrangler = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf-8");
  assert.ok(wrangler.includes(`"${DATA_CRON}"`));
  const env = { DATA: fakeKv({ "water-history.json": "[]" }) };
  const run = async (minute) => {
    calls.length = 0;
    await worker.default.scheduled({ cron: DATA_CRON, scheduledTime: Date.parse(`2026-12-30T14:${minute}:42Z`) }, env);
    return JSON.parse(env.DATA.store.get("summary.json"));
  };

  let summary = await run(30);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((link) => link.startsWith("https://www.cwa.gov.tw/")));
  assert.equal(summary.weather.current.temperatureC, "19");
  assert.equal(summary.warnings, null);
  assert.ok(Date.now() - Date.parse(summary.weather.forecastAt) < 60_000);

  summary = await run(32);
  assert.deepEqual(calls, [WATER_OPENDATA_URL]); // winfo is not asked while open data works
  assert.equal(summary.water.level, "0.74m");
  assert.equal(summary.weather.current.temperatureC, "19");
  assert.equal(JSON.parse(env.DATA.store.get("water-history.json")).length, 1);
  assert.ok(!env.DATA.puts.includes("camera.jpg")); // the page loads the station photo itself

  summary = await run(34);
  assert.deepEqual(new Set(calls), new Set([CWA_WARN_CONTENT_URL, CWA_WARN_TOWN_URL, POWER_URL]));
  assert.deepEqual(summary.warnings.items, []);
  assert.equal(summary.power.load, 2983);
  assert.equal(summary.water.level, "0.74m");
  assert.equal(summary.weather.current.temperatureC, "19");
  assert.deepEqual(Object.keys(env.DATA.metadata.get("summary.json").steps), ["weather", "water", "warnings"]);
});

test("the weather comes from 中壢區 only when the station fails or has stopped", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const calls = [];
  let station, town;
  const gt = (id, { hoursAgo = 0, temperature = "19" }) =>
    new Response(`var GT_Time = {'C':'${cwaTime(hoursAgo)}'};\nvar GT = {'${id}':{'C_T':'${temperature}','RH':'90'}};`);
  t.mock.method(globalThis, "fetch", async (url) => {
    const link = String(url);
    calls.push(link);
    const place = [WEATHER_TOWN.gtUrl, WEATHER_TOWN.forecastUrl].includes(link) ? WEATHER_TOWN : WEATHER_STATION;
    const state = place === WEATHER_TOWN ? town : station;
    if (!state) return new Response("", { status: 503 });
    return link === place.gtUrl ? gt(place.id, state) : new Response(FORECAST_PAGE);
  });
  const previous = { weather: { station: "農工中心", current: { temperatureC: "7" } } };
  const run = async (stationState, townState) => {
    [station, town] = [stationState, townState];
    calls.length = 0;
    clearFetchCache();
    const { summary } = await collect(previous, [], ["weather"]);
    return [summary.weather.station, summary.weather.backup, summary.weather.current.temperatureC, calls.length];
  };

  assert.deepEqual(await run({}, { temperature: "21" }), ["農工中心", undefined, "19", 2]); // the town is not asked
  assert.deepEqual(await run({ hoursAgo: 2 }, { temperature: "21" }), ["農工中心", undefined, "19", 2]);
  assert.deepEqual(await run(null, { temperature: "21" }), ["中壢區", true, "21", 4]);
  assert.deepEqual(await run({ hoursAgo: 4 }, { temperature: "21" }), ["中壢區", true, "21", 4]);
  assert.deepEqual(await run({ temperature: "-" }, { temperature: "21" }), ["中壢區", true, "21", 4]);
  assert.deepEqual(await run({ hoursAgo: 4 }, { hoursAgo: 4, temperature: "21" }), ["農工中心", undefined, "19", 4]);
  assert.deepEqual(await run({ hoursAgo: 4 }, null), ["農工中心", undefined, "19", 4]);
  assert.deepEqual(await run(null, null), ["農工中心", undefined, "7", 4]); // the last good value stays
});

test("the stream and the warnings run every 10 minutes, and unchanged data is stored every 20", async (t) => {
  const calls = mockSources(t);
  let now;
  t.mock.method(Date, "now", () => now);
  const writes = [];
  const env = { DATA: fakeKv({ "water-history.json": "[]" }) };
  const count = { weather: 0, water: 0, warnings: 0 };
  for (const minute of DATA_CRON.split(" ")[0].split(",")) {
    calls.length = env.DATA.puts.length = 0;
    clearFetchCache(); // it lasts a minute; the real runs are further apart
    const at = `2026-12-30T14:${minute.padStart(2, "0")}:42Z`;
    now = Date.parse(at);
    await worker.default.scheduled({ cron: DATA_CRON, scheduledTime: now }, env);
    const step = calls.includes(WATER_OPENDATA_URL) ? "water" : calls.includes(CWA_WARN_TOWN_URL) ? "warnings" : "weather";
    count[step] += 1;
    assert.equal(calls.includes(POWER_URL), minute === "34");
    if (env.DATA.puts.includes("summary.json")) writes.push(minute);
    assert.equal(env.DATA.puts.includes("water-history.json"), minute === "32");
  }
  // The same readings each time. Minute 30 has the weather and 34 the power data.
  assert.deepEqual(writes, ["2", "4", "22", "24", "30", "34", "42", "54"]);
  assert.deepEqual(count, { weather: 1, water: 6, warnings: 6 });
});

test("a failed source keeps its stored value, and winfo is asked when open data has no level", async (t) => {
  const calls = mockSources(t, { openData: "<html></html>" });
  const stored = {
    weather: { current: { temperatureC: "7" } },
    water: { found: true, level: "0.8m", observedAt: "2026-12-30 22:20:00" },
    warnings: { items: [], checkedAt: "x" },
  };
  const env = { DATA: fakeKv({ "water-history.json": "[]", "summary.json": JSON.stringify(stored) }) };
  await worker.default.scheduled({ cron: DATA_CRON, scheduledTime: Date.parse("2026-12-30T14:32:42Z") }, env);
  assert.equal(calls.filter((link) => link.includes("winfo.tycg.gov.tw")).length, 3);
  const summary = JSON.parse(env.DATA.store.get("summary.json"));
  assert.deepEqual(summary.weather, stored.weather);
  assert.deepEqual(summary.water, stored.water); // no source had a level
  assert.deepEqual(summary.warnings, stored.warnings);
});

test("reading the summary runs one overdue step at a time", async (t) => {
  mockSources(t);
  const env = { DATA: fakeKv({ "water-history.json": "[]", "summary.json": "{}" }) };
  const read = async () => {
    const tasks = [];
    await worker.default.fetch(new Request("https://example.test/data/summary.json"), env, { waitUntil: (p) => tasks.push(p) });
    await Promise.all(tasks);
    return [tasks.length, Object.keys(env.DATA.metadata.get("summary.json")?.steps ?? {})];
  };
  assert.deepEqual(await read(), [1, ["weather"]]);
  assert.deepEqual(await read(), [1, ["weather", "water"]]);
  assert.deepEqual(await read(), [1, ["weather", "water", "warnings"]]);
  assert.deepEqual(await read(), [0, ["weather", "water", "warnings"]]);
  // Unchanged data is stored every 20 minutes; past 35 the 10-minute steps are overdue,
  // but not the hourly weather.
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 40 * 60_000);
  const { steps } = env.DATA.metadata.get("summary.json");
  await read();
  const after = env.DATA.metadata.get("summary.json").steps;
  assert.equal(after.weather, steps.weather);
  assert.ok(after.water > steps.water);
});
