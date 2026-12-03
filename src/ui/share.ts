// A new answer, with every part equal to the previous answer's replaced by
// that previous part. The pages' rows are memoized on their objects, so after
// a refetch only the rows that changed render again. No JSX here, so
// node:test runs it directly.

/** What identifies an item of a list across answers, when it has one: rows can shift as a span moves on. */
function itemKey(item: unknown): string | null {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  for (const field of ["id", "rootId", "threadId", "sessionId", "number"]) {
    const value = record[field];
    if (typeof value === "string" || typeof value === "number") return `${field}:${value}`;
  }
  if (typeof record.seq === "number") return `seq:${String(record.kind)}:${record.seq}`;
  if (typeof record.start === "number") return `start:${record.start}`;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * `next`, sharing every subtree deep-equal to its counterpart in `previous`.
 * Returns `previous` itself when the two are deep-equal. Items of lists are
 * matched by their key (`itemKey`), else by position. For JSON values.
 */
export function shareEqual<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const byKey = new Map<string, unknown>();
    for (const item of previous) {
      const key = itemKey(item);
      if (key !== null && !byKey.has(key)) byKey.set(key, item);
    }
    let same = previous.length === next.length;
    const out = next.map((item: unknown, index: number) => {
      const key = itemKey(item);
      const counterpart = key !== null && byKey.has(key) ? byKey.get(key) : previous[index];
      const shared = shareEqual(counterpart, item);
      if (shared !== previous[index]) same = false;
      return shared;
    });
    return (same ? previous : out) as T;
  }
  if (isRecord(previous) && isRecord(next)) {
    const keys = Object.keys(next);
    let same = keys.length === Object.keys(previous).length;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const shared = shareEqual(previous[key], next[key]);
      out[key] = shared;
      if (shared !== previous[key] || !(key in previous)) same = false;
    }
    return (same ? previous : out) as T;
  }
  return next;
}
