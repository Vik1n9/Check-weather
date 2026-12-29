import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

import { CATEGORIES, buildData, normalizeSelection } from "../demo/scenarios.js";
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
    },
    warning: {
      none: ["normal", "normal", "normal"],
      heavy: ["normal", "normal", "normal"],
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

test("buildDemoHtml puts demo.js before app.js and rejects pages without app.js", async () => {
  const html = await readFile(new URL("../docs/index.html", import.meta.url), "utf-8");
  const page = buildDemoHtml(html);
  assert.ok(page.includes('<title>【測試】農工中心氣象與水位</title>'));
  assert.ok(page.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(page.includes('<link rel="stylesheet" href="./demo.css">'));
  assert.ok(page.indexOf("./demo.js") < page.indexOf("./app.js"));
  const withoutApp = html.replace('<script src="./app.js" type="module"></script>', "");
  assert.throws(() => buildDemoHtml(withoutApp), /app\.js/);
});

test("production docs contain no demo hooks", async () => {
  const dir = new URL("../docs/", import.meta.url);
  const entries = await readdir(dir, { withFileTypes: true });
  const forbidden = ["demo.js", "demo.css", "scenarios.js", "demoPanel", "URLSearchParams"];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(html|js|css)$/.test(entry.name)) continue;
    const content = await readFile(new URL(entry.name, dir), "utf-8");
    for (const token of forbidden) {
      assert.ok(!content.includes(token), `${entry.name} contains ${token}`);
    }
  }
});

test("wrangler.demo.jsonc is isolated from production", async () => {
  const demo = await readFile(new URL("../wrangler.demo.jsonc", import.meta.url), "utf-8");
  const prod = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf-8");
  for (const key of ["routes", "triggers", "kv_namespaces", "voriens.dev"]) {
    assert.ok(!demo.includes(key), `demo config contains ${key}`);
  }
  const name = (text) => text.match(/"name"\s*:\s*"([^"]+)"/)?.[1];
  assert.ok(name(demo));
  assert.notEqual(name(demo), name(prod));
  assert.ok(!/"main"\s*:/.test(demo));
});
