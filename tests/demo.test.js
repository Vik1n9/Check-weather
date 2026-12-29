import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { CATEGORIES, buildData, normalizeSelection } from "../docs/demo/scenarios.js";
import { activeQuakes, evaluateAlert } from "../docs/alert.js";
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
      stale: ["normal", "normal", "unknown"],
      missing: ["normal", "normal", "unknown"],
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

test("water history rises to the current level only in the last 12 hours", () => {
  const now = Date.parse("2026-12-30T03:00:00Z");
  const { history } = buildData({ water: "red" }, now, now);
  const dayBeforeEnd = history.at(-25)[1];
  const last = history.at(-1)[1];
  assert.ok(dayBeforeEnd < 1.0, `24h before end was ${dayBeforeEnd}`);
  assert.equal(last, 2.95);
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
});
