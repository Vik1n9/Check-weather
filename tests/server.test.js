import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  parseWaterRows,
  parseRiverStations,
  parseWStationDetail,
  parseWaterChart,
  parseOpenDataStation,
  buildOpenDataChart,
  parseRainProbability,
  parseRainSlots,
  parseWarnings,
  parseTaipeiTime,
  appendWaterHistory,
  readScriptVar,
  getQuakes,
  QUAKE_CRON,
  quakeTrigger,
  parseQuakeList,
  parseQuakeReport,
  getCameraSnapshot,
} from "../scripts/sources.mjs";
import { activeQuakes, evaluateAlert } from "../docs/alert.js";
import * as worker from "../worker/index.js";
import { tempColor } from "../docs/temp-color.js";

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

  assert.equal(run("0.8m", { age: 4 }).water.state, "unknown");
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

test("getCameraSnapshot accepts stills and rejects streams, errors and empty bodies", async (t) => {
  const answer = (body, type, status = 200) =>
    t.mock.method(globalThis, "fetch", async () => new Response(body, { status, headers: { "Content-Type": type } }));
  answer("jpeg-bytes", "image/jpeg");
  const shot = await getCameraSnapshot("https://camera.test/");
  assert.equal(shot.type, "image/jpeg");
  assert.equal(shot.body.byteLength, 10);
  for (const [body, type, status] of [
    ["x", "multipart/x-mixed-replace; boundary=f"],
    ["<html>", "text/html"],
    ["x", "image/jpeg", 503],
    ["", "image/jpeg"],
  ]) {
    answer(body, type, status);
    await assert.rejects(getCameraSnapshot("https://camera.test/"), /camera answered/);
  }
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
