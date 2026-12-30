import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { CATEGORIES, buildData, normalizeSelection } from "../docs/demo/scenarios.js";
import { activeQuakes, evaluateAlert, evaluatePower } from "../docs/alert.js";
import { quakeTrigger } from "../scripts/sources.mjs";
import { buildDemoHtml } from "../scripts/build-demo.mjs";

test("each option of each category gives the expected alert result", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const expected = {
    rain: {
      none: ["normal", "normal", "normal"],
      yellow: ["yellow", "yellow", "normal"],
      red: ["red", "red", "normal"],
      unknown: ["unknown", "unknown", "normal"],
    },
    water: {
      normal: ["normal", "normal", "normal"],
      yellow: ["yellow", "normal", "yellow"],
      red: ["red", "normal", "red"],
      stale: ["normal", "normal", "normal"],
      missing: ["normal", "normal", "unknown"],
    },
    power: {
      normal: ["normal", "normal", "normal"],
      yellow: ["yellow", "normal", "normal"],
      orange: ["yellow", "normal", "normal"],
      red: ["red", "normal", "normal"],
      black: ["red", "normal", "normal"],
      stale: ["normal", "normal", "normal"],
    },
    reservoir: {
      full: ["normal", "normal", "normal"],
      half: ["normal", "normal", "normal"],
      low: ["normal", "normal", "normal"],
      missing: ["normal", "normal", "normal"],
    },
    quake: {
      none: ["normal", "normal", "normal"],
      town: ["severe", "normal", "normal"],
      county: ["severe", "normal", "normal"],
      strong: ["severe", "normal", "normal"],
      multiple: ["severe", "normal", "normal"],
      aftershock: ["severe", "normal", "normal"],
    },
    warning: {
      none: ["normal", "normal", "normal"],
      heavy: ["red", "normal", "normal"],
      torrential: ["severe", "normal", "normal"],
      storm: ["severe", "normal", "normal"],
      wind: ["severe", "normal", "normal"],
      typhoon: ["severe", "normal", "normal"],
      multiple: ["severe", "normal", "normal"],
    },
    system: {
      ok: ["normal", "normal", "normal"],
      stale: ["normal", "normal", "normal"],
      weatherLate: ["unknown", "unknown", "normal"],
      weatherBackup: ["normal", "normal", "normal"],
      warningsLate: ["normal", "normal", "normal"],
      warningsBackup: ["severe", "normal", "normal"],
      quakeLate: ["normal", "normal", "normal"],
    },
  };

  for (const { key, options } of CATEGORIES) {
    for (const option of options) {
      const selection = normalizeSelection({ [key]: option.value });
      const data = buildData(selection, now, now);
      const alert = evaluateAlert(data.summary, now, activeQuakes(data.quakes, [], now));
      assert.deepEqual(
        [alert.level, alert.rainLevel, alert.water.state],
        expected[key][option.value],
        `${key}=${option.value}`,
      );
    }
  }
});

test("weatherBackup names the other place", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const { weather } = buildData({ system: "weatherBackup" }, now, now).summary;
  assert.deepEqual([weather.station, weather.backup], ["中壢區", true]);
  assert.equal(buildData({}, now, now).summary.weather.backup, undefined);
});

test("warningsBackup marks the backup item and keeps checkedAt 45 minutes old", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const system = CATEGORIES.find((category) => category.key === "system");
  const values = system.options.map((option) => option.value);
  assert.equal(values.indexOf("warningsBackup"), values.indexOf("warningsLate") + 1);
  assert.equal(system.options.find((option) => option.value === "warningsBackup").label, "特報改用備援資料");

  const data = buildData({ system: "warningsBackup" }, now, now);
  const warnings = data.summary.warnings;
  assert.equal(warnings.checkedAt, new Date(now - 45 * 60_000).toISOString());
  assert.equal(warnings.backupAt, new Date(now).toISOString());
  assert.equal(warnings.items.length, 1);
  assert.equal(warnings.items[0].name, "陸上強風特報（黃色燈號）");
  assert.equal(warnings.items[0].backup, true);
  assert.ok(Date.parse(warnings.items[0].validTo) > now);
});

test("power scenarios evaluate to their official light and reservoir data has no history", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const states = { normal: "normal", yellow: "yellow", orange: "orange", red: "red", black: "black", stale: "unknown" };
  for (const [value, state] of Object.entries(states)) {
    const data = buildData({ power: value }, now, now);
    assert.equal(evaluatePower(data.summary.power, now).state, state, `power=${value}`);
    assert.deepEqual(data.power, data.summary.power);
  }
  const reservoir = buildData({ reservoir: "low" }, now, now);
  assert.equal(reservoir.summary.reservoir.percent, 10);
  assert.equal(buildData({ reservoir: "missing" }, now, now).summary.reservoir, null);
  assert.ok(!("history" in reservoir));
});

test("rain data rebuilt at a later time still evaluates as red", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const quakeAt = now - 3600_000;
  const later = now + 5 * 3600_000;
  const data = buildData({ rain: "red" }, later, quakeAt);
  const alert = evaluateAlert(data.summary, later, activeQuakes(data.quakes, [], later));
  assert.equal(alert.level, "red");
  assert.equal(alert.rainLevel, "red");
});

test("the strongest quake is shown after a weaker aftershock", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const data = buildData({ quake: "aftershock" }, now, now);
  assert.equal(data.quakes.items.length, 2);
  const shown = activeQuakes(data.quakes, [], now);
  assert.equal(shown[0].intensity, "5弱");
  assert.equal(shown[1].intensity, "2級");
});

test("each simulated earthquake has the scope and level quakeTrigger gives", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const quakeAt = now - 10 * 60_000;
  for (const { value } of CATEGORIES.find((category) => category.key === "quake").options) {
    const data = buildData({ quake: value }, now, quakeAt);
    for (const quake of data.quakes.items) {
      assert.deepEqual(
        quakeTrigger({ intensity: quake.intensity, countyIntensity: quake.countyIntensity }),
        { scope: quake.scope, level: quake.level },
      );
      assert.ok(quake.title.startsWith("【測試】"));
      assert.equal(quake.until, new Date(quakeAt + 2 * 3600_000).toISOString());
    }
  }
});

const read = (file) => readFile(new URL(`../docs/${file}`, import.meta.url), "utf-8");

test("the test page is the current dashboard page plus the demo files", async () => {
  const html = await read("index.html");
  const page = await read("demo/index.html");
  assert.equal(page, buildDemoHtml(html), "run: npm run demo:build");
  assert.match(page, /<title>【測試】/);
  assert.ok(page.indexOf("./demo/demo.js") > 0 && page.indexOf("./demo/demo.js") < page.indexOf("./app.js"));
  assert.ok(!page.includes("demo-link"));
  assert.throws(() => buildDemoHtml(html.replace('<script src="./app.js" type="module"></script>', "")), /app\.js/);
});

test("the dashboard only links to the test page and cannot simulate anything itself", async () => {
  const html = await read("index.html");
  assert.equal(html.match(/demo\//g).length, 1);
  assert.match(html, /<a class="demo-link" href="\.\/demo\/">測試<\/a>/);
  for (const file of ["app.js", "alert.js"])
    assert.doesNotMatch(await read(file), /URLSearchParams|location\.search|scenarios\.js|buildData/);
  assert.doesNotMatch(await read("demo/demo.js"), /water-history\.json/);
  assert.match(await read("demo/demo.js"), /"power\.json": "power"/);
});
