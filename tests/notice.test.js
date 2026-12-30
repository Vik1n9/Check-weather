import test from "node:test";
import assert from "node:assert/strict";

import { activeQuakes, evaluateAlert } from "../docs/alert.js";
import {
  ALARM_FORGET_MS,
  ALARM_NOTICE_MS,
  currentAlarms,
  NOTICE_HOURS,
  NOTICE_MS,
  noticeContent,
  noticeSlot,
  trackAlarms,
} from "../docs/notice.js";
import { buildData, normalizeSelection } from "../docs/demo/scenarios.js";

const NOW = Date.parse("2026-12-30T03:00:00Z"); // 11:00 Taipei

function alertFor(selection, now = NOW) {
  const data = buildData(normalizeSelection(selection), now, now);
  return evaluateAlert(data.summary, now, activeQuakes(data.quakes, [], now));
}

function content(selection, flags = {}) {
  return noticeContent(alertFor(selection), {
    hasWarnings: true,
    stale: false,
    quakeLate: false,
    ...flags,
  });
}

test("noticeSlot covers each scheduled hour for exactly five Taipei minutes", () => {
  const at = (local) => Date.parse(`${local}+08:00`);
  assert.deepEqual(NOTICE_HOURS, [9, 12, 15, 17]);
  assert.equal(NOTICE_MS, 5 * 60_000);

  assert.equal(noticeSlot(at("2026-12-31T08:59:59")), null);
  assert.deepEqual(noticeSlot(at("2026-12-31T09:00:00")), {
    id: "2026-12-31T09",
    until: at("2026-12-31T09:05:00"),
  });
  assert.deepEqual(noticeSlot(at("2026-12-31T09:04:59")), {
    id: "2026-12-31T09",
    until: at("2026-12-31T09:05:00"),
  });
  assert.equal(noticeSlot(at("2026-12-31T09:05:00")), null);
  assert.deepEqual(noticeSlot(at("2026-12-31T12:00:00")), {
    id: "2026-12-31T12",
    until: at("2026-12-31T12:05:00"),
  });
  assert.deepEqual(noticeSlot(at("2026-12-31T15:00:00")), {
    id: "2026-12-31T15",
    until: at("2026-12-31T15:05:00"),
  });
  assert.deepEqual(noticeSlot(at("2026-12-31T17:00:00")), {
    id: "2026-12-31T17",
    until: at("2026-12-31T17:05:00"),
  });
  assert.equal(noticeSlot(at("2026-12-31T10:00:00")), null);
});

test("noticeContent reports a normal dashboard when nothing is wrong", () => {
  assert.deepEqual(content({}), {
    tone: "normal",
    label: "",
    items: ["目前各項數據正常"],
  });
});

test("one warning keeps its parentheses while several alarms drop them", () => {
  assert.deepEqual(content({ warning: "wind" }), {
    tone: "alarm",
    label: "1 項警報",
    items: ["陸上強風特報（黃色燈號）"],
  });

  assert.deepEqual(content({ warning: "wind", water: "yellow" }), {
    tone: "alarm",
    label: "2 項警報",
    items: ["陸上強風特報", "溪水位 2.45 m 黃色警戒"],
  });
});

test("noticeContent lists every alarm in priority order", () => {
  assert.deepEqual(content({ warning: "multiple", water: "red", rain: "red", power: "red" }), {
    tone: "alarm",
    label: "6 項警報",
    items: [
      "豪雨特報",
      "大雷雨即時訊息",
      "大雨特報",
      "溪水位 2.95 m 紅色警戒",
      "即將降雨",
      "限電警戒（紅燈）",
    ],
  });
});

test("warnings that do not change the background are not alarms", () => {
  const now = NOW;
  const fog = { code: "W28", name: "濃霧特報", area: "中壢區", severe: false };
  const show = (selection) => {
    const data = buildData(normalizeSelection(selection), now, now);
    data.summary.warnings.items.push(fog);
    return noticeContent(evaluateAlert(data.summary, now, []), { hasWarnings: true, stale: false, quakeLate: false });
  };
  assert.deepEqual(show({}).items, ["目前各項數據正常"]);
  assert.deepEqual(show({ warning: "heavy" }), { tone: "alarm", label: "1 項警報", items: ["大雨特報"] });
});

test("noticeContent names water, rain and power alarms on their own", () => {
  assert.deepEqual(content({ water: "red" }).items, ["溪水位 2.95 m 紅色警戒"]);
  assert.deepEqual(content({ rain: "red" }).items, ["即將降雨"]);
  assert.deepEqual(content({ rain: "yellow" }).items, ["降雨注意"]);
  assert.deepEqual(content({ power: "yellow" }).items, ["供電吃緊（黃燈）"]);
});

test("an alarm wins even when data is missing or stale", () => {
  assert.deepEqual(
    content({ rain: "unknown", water: "yellow" }, { hasWarnings: false, stale: true, quakeLate: true }),
    {
      tone: "alarm",
      label: "1 項警報",
      items: ["溪水位 2.45 m 黃色警戒"],
    },
  );
});

test("stale data and a late quake check are unknown reasons in order", () => {
  assert.deepEqual(content({}, { stale: true }), {
    tone: "unknown",
    label: "資料不足",
    items: ["資料過舊，無法確認是否正常"],
  });
  assert.deepEqual(content({}, { stale: true, quakeLate: true }), {
    tone: "unknown",
    label: "資料不足",
    items: ["資料過舊，地震偵測中斷，無法確認是否正常"],
  });
  assert.deepEqual(content({}, { quakeLate: true }), {
    tone: "unknown",
    label: "資料不足",
    items: ["地震偵測中斷，無法確認是否正常"],
  });
});

test("a failed first load lists every missing source instead of stale", () => {
  const alert = evaluateAlert(null, NOW, []);
  assert.deepEqual(noticeContent(alert, { hasWarnings: false, stale: false, quakeLate: false }), {
    tone: "unknown",
    label: "資料不足",
    items: ["特報、降雨預報、水位、電力資料不足，無法確認是否正常"],
  });
});

test("missing data names each missing source in order", () => {
  assert.deepEqual(
    content({ rain: "unknown", water: "missing", power: "stale", warning: "none" }, { hasWarnings: false }),
    {
      tone: "unknown",
      label: "資料不足",
      items: ["特報、降雨預報、水位、電力資料不足，無法確認是否正常"],
    },
  );
  assert.deepEqual(content({}, { hasWarnings: false }), {
    tone: "unknown",
    label: "資料不足",
    items: ["特報資料不足，無法確認是否正常"],
  });
  assert.deepEqual(content({ water: "missing" }, { quakeLate: true }), {
    tone: "unknown",
    label: "資料不足",
    items: ["水位資料不足，地震偵測中斷，無法確認是否正常"],
  });
});

test("alarm banner timings", () => {
  assert.equal(ALARM_NOTICE_MS, 10 * 60_000);
  assert.equal(ALARM_FORGET_MS, 60 * 60_000);
});

test("currentAlarms maps each alarm source to its key and rank", () => {
  const alarms = (alert) =>
    Object.fromEntries(currentAlarms(alert).map(({ key, rank }) => [key, rank]));
  assert.deepEqual(alarms({
    warnings: [
      { code: "W25-3", name: "陸上強風特報", severe: true },
      { code: "W26-2", name: "豪雨特報", severe: true },
      { code: "TY_WARN", name: "海上陸上颱風警報", severe: true },
      { code: "TY_WIND", name: "颱風強風告警", severe: true },
      { code: "W33", name: "大雷雨即時訊息", severe: true },
    ],
  }), { W25: 3, W26: 2, TY_WARN: 2, TY_WIND: 1, W33: 1 });
  assert.deepEqual(
    alarms({ warnings: [{ code: "TY_WARN", name: "海上颱風警報", severe: true }] }),
    { TY_WARN: 1 },
  );
  for (const [state, rank] of [["yellow", 1], ["red", 2]]) {
    assert.deepEqual(alarms({ water: { state } }), { water: rank });
    assert.deepEqual(alarms({ rainLevel: state }), { rain: rank });
  }
  for (const [state, rank] of [["yellow", 1], ["orange", 2], ["red", 3], ["black", 4]]) {
    assert.deepEqual(alarms({ power: { state } }), { power: rank });
  }
});

test("currentAlarms keeps one entry with the higher rank for repeated warnings", () => {
  assert.deepEqual(currentAlarms({
    warnings: [
      { code: "W26-1", name: "大雨特報", severe: false },
      { code: "W26-2", name: "豪雨特報", severe: true },
    ],
  }), [{ key: "W26", rank: 2 }]);
});

test("currentAlarms ignores fog and an open earthquake", () => {
  assert.deepEqual(currentAlarms({
    warnings: [
      { code: "W28", name: "濃霧特報", severe: false },
      { name: "地震報告（中壢區 2級）", severe: true },
    ],
  }), []);
});

const alarm = (key, rank) => ({ key, rank });

test("trackAlarms triggers a new alarm and keeps the same alarm quiet", () => {
  const first = trackAlarms({}, [alarm("W26", 2)], NOW);
  assert.equal(first.triggered, true);
  assert.deepEqual(first.seen, { W26: { rank: 2, at: NOW } });

  const same = trackAlarms(first.seen, [alarm("W26", 2)], NOW + 60_000);
  assert.equal(same.triggered, false);
  assert.deepEqual(same.seen, { W26: { rank: 2, at: NOW + 60_000 } });
});

test("trackAlarms triggers on a higher rank but not a lower rank", () => {
  const base = { W26: { rank: 1, at: NOW } };
  const higher = trackAlarms(base, [alarm("W26", 2)], NOW + 60_000);
  assert.equal(higher.triggered, true);
  assert.deepEqual(higher.seen, { W26: { rank: 2, at: NOW + 60_000 } });

  const lower = trackAlarms(higher.seen, [alarm("W26", 1)], NOW + 120_000);
  assert.equal(lower.triggered, false);
  assert.deepEqual(lower.seen, higher.seen);
});

test("trackAlarms does not trigger when an alarm returns after 59 minutes", () => {
  const seen = { W26: { rank: 2, at: NOW } };
  const back = trackAlarms(seen, [alarm("W26", 2)], NOW + 59 * 60_000);
  assert.equal(back.triggered, false);
  assert.deepEqual(back.seen, { W26: { rank: 2, at: NOW + 59 * 60_000 } });
});

test("trackAlarms triggers when an alarm returns after 61 minutes", () => {
  const seen = { W26: { rank: 2, at: NOW } };
  const back = trackAlarms(seen, [alarm("W26", 2)], NOW + 61 * 60_000);
  assert.equal(back.triggered, true);
  assert.deepEqual(back.seen, { W26: { rank: 2, at: NOW + 61 * 60_000 } });
});

test("trackAlarms triggers a second alarm while the first continues", () => {
  const first = trackAlarms({}, [alarm("W26", 2)], NOW);
  const second = trackAlarms(
    first.seen,
    [alarm("W26", 2), alarm("water", 1)],
    NOW + 60_000,
  );
  assert.equal(second.triggered, true);
  assert.deepEqual(second.seen, {
    W26: { rank: 2, at: NOW + 60_000 },
    water: { rank: 1, at: NOW + 60_000 },
  });
});

test("trackAlarms does not change its arguments", () => {
  const seen = { W26: { rank: 1, at: NOW }, water: { rank: 2, at: NOW } };
  const alarms = [alarm("W26", 2), alarm("rain", 1)];
  const seenBefore = structuredClone(seen);
  const alarmsBefore = structuredClone(alarms);
  const result = trackAlarms(seen, alarms, NOW + 120_000);
  assert.deepEqual(seen, seenBefore);
  assert.deepEqual(alarms, alarmsBefore);
  assert.notEqual(result.seen, seen);
  assert.notEqual(result.seen.W26, seen.W26);
});
