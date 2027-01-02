// KV writes are limited per day for the whole account (README), so a value is only
// written when its content changed.

// Times that change on every run although the data is the same. Observation times
// (observedAt, publishedAt) are data: the page shows them.
export const VOLATILE_FIELDS = [
  "fetchedAt", "checkedAt", "updatedAt", "generatedAt", "generatedAtTaipei", "forecastAt", "backupAt",
];

// Totals of this isolate, for the log.
export const kvStats = { written: 0, skipped: 0 };

export async function contentHash(value, ignore = VOLATILE_FIELDS) {
  const text = JSON.stringify(value, (key, field) => (ignore.includes(key) ? undefined : field));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Returns true when it wrote. Options:
// - ignore: the fields left out of the comparison.
// - stored: the metadata of the stored value, if the caller has already read it.
// - metadata: more metadata to store with the hash.
// - force: write in any case, e.g. to renew a checkedAt the page judges the age by.
export async function putIfChanged(kv, key, value, { ignore, stored, metadata, force = false } = {}) {
  const old = stored === undefined ? (await kv.getWithMetadata(key)).metadata : stored;
  const hash = await contentHash(value, ignore);
  const changed = old?.hash !== hash;
  const write = changed || force;
  if (write) {
    await kv.put(key, JSON.stringify(value), { metadata: { ...metadata, hash, writtenAt: Date.now() } });
    kvStats.written += 1;
  } else kvStats.skipped += 1;
  const result = changed ? "written" : write ? "written (renewed)" : "skipped";
  console.log(`[kv] ${key} ${result}; total written ${kvStats.written}, skipped ${kvStats.skipped}`);
  return write;
}
