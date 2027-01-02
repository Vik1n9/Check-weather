import assert from "node:assert/strict";
import { test } from "node:test";

import { contentHash, kvStats, putIfChanged } from "../worker/kv.js";

function fakeKv() {
  const store = new Map();
  return {
    store,
    puts: 0,
    async getWithMetadata(key) {
      return store.get(key) ?? { value: null, metadata: null };
    },
    async put(key, value, options) {
      this.puts += 1;
      store.set(key, { value, metadata: options?.metadata ?? null });
    },
  };
}

test("putIfChanged skips the same content and writes new content", async (t) => {
  t.mock.method(console, "log", () => {});
  const kv = fakeKv();
  const before = { ...kvStats };
  assert.equal(await putIfChanged(kv, "a", { level: 1 }), true);
  assert.equal(await putIfChanged(kv, "a", { level: 1 }), false);
  assert.equal(await putIfChanged(kv, "a", { level: 2 }), true);
  assert.equal(kv.puts, 2);
  assert.deepEqual(JSON.parse(kv.store.get("a").value), { level: 2 });
  assert.match(kv.store.get("a").metadata.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(kvStats, { written: before.written + 2, skipped: before.skipped + 1 });
});

test("putIfChanged ignores check times at any depth, but not observation times", async (t) => {
  t.mock.method(console, "log", () => {});
  const kv = fakeKv();
  const value = (minute, observed = 0) => ({
    generatedAt: `12:0${minute}`,
    warnings: { items: [], checkedAt: `12:0${minute}` },
    water: { level: "0.8m", observedAt: `12:0${observed}` },
  });
  assert.equal(await putIfChanged(kv, "a", value(1)), true);
  assert.equal(await putIfChanged(kv, "a", value(2)), false);
  assert.equal(JSON.parse(kv.store.get("a").value).generatedAt, "12:01");
  assert.equal(await putIfChanged(kv, "a", value(2, 1)), true);
  // A value made of check times only can be compared in full.
  assert.notEqual(await contentHash({ checkedAt: 1 }, []), await contentHash({ checkedAt: 2 }, []));
});

test("putIfChanged renews the same content on force and keeps extra metadata", async (t) => {
  t.mock.method(console, "log", () => {});
  const kv = fakeKv();
  await putIfChanged(kv, "a", { checkedAt: 1 }, { metadata: { steps: { water: 5 } } });
  const { metadata } = kv.store.get("a");
  assert.deepEqual(metadata.steps, { water: 5 });
  assert.equal(await putIfChanged(kv, "a", { checkedAt: 2 }, { stored: metadata }), false);
  assert.equal(await putIfChanged(kv, "a", { checkedAt: 2 }, { stored: metadata, force: true }), true);
  assert.equal(JSON.parse(kv.store.get("a").value).checkedAt, 2);
});

test("a value stored without a hash, before putIfChanged, is written once", async (t) => {
  t.mock.method(console, "log", () => {});
  const kv = fakeKv();
  kv.store.set("a", { value: `{"x":1}`, metadata: { steps: {} } });
  assert.equal(await putIfChanged(kv, "a", { x: 1 }), true);
  assert.equal(await putIfChanged(kv, "a", { x: 1 }), false);
});
