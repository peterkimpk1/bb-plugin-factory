// The date range on the Dashboard and the Runs list (NM-3873): a preset or
// whole UTC days, carried as a key, bounded, and handed to the metrics command
// through its {since} and {until} placeholders.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { DEFAULT_RANGE_KEY, RANGE_KEY_PATTERN, fillRange, inRange, parseRangeKey, rangeBounds, rangeKey, rangeLabel, takesRange } = await import("../src/range.ts");

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-14T17:30:00.000Z");

test("a range round-trips through its key, and only the picker's keys parse", () => {
  for (const key of ["1d", "7d", "14d", "30d", "2026-12-01..2026-12-07", "2026-12-14..2026-12-14"]) {
    assert.equal(rangeKey(parseRangeKey(key)), key);
    assert.match(key, RANGE_KEY_PATTERN);
  }
  assert.equal(DEFAULT_RANGE_KEY, "7d");
  for (const bad of ["0d", "3d", "365d", "7", "2026-12-07..2026-12-01", "2026-02-30..2026-03-01", "2026-01-01..2026-12-31", "2026-12-01", "x..y"]) {
    assert.equal(parseRangeKey(bad), null, bad);
  }
});

test("the last N days end now; dates cover whole UTC days and stop at now", () => {
  assert.deepEqual(rangeBounds(parseRangeKey("7d"), NOW), { since: NOW - 7 * DAY, until: NOW });
  assert.deepEqual(rangeBounds(parseRangeKey("2026-12-01..2026-12-07"), NOW), {
    since: Date.parse("2026-12-01T00:00:00.000Z"),
    until: Date.parse("2026-12-08T00:00:00.000Z"),
  });
  assert.deepEqual(rangeBounds(parseRangeKey("2026-12-10..2026-12-14"), NOW), { since: Date.parse("2026-12-10T00:00:00.000Z"), until: NOW }, "today ends now");
  const range = parseRangeKey("2026-12-01..2026-12-07");
  assert.equal(inRange(range, NOW, Date.parse("2026-12-07T23:59:59.000Z")), true);
  assert.equal(inRange(range, NOW, Date.parse("2026-12-08T00:00:00.000Z")), false);
});

test("the picker says what a range covers", () => {
  assert.equal(rangeLabel(parseRangeKey("1d")), "Last 24 hours");
  assert.equal(rangeLabel(parseRangeKey("30d")), "Last 30 days");
  assert.equal(rangeLabel(parseRangeKey("2026-12-01..2026-12-07")), "Dec 1 – Dec 7");
  assert.equal(rangeLabel(parseRangeKey("2026-12-03..2026-12-03")), "Dec 3");
});

test("a command takes the range only through both placeholders, filled with ISO times", () => {
  const command = "npm run --silent metrics:factory -- --since {since} --until {until} --json";
  assert.equal(takesRange(command), true);
  assert.equal(takesRange("npm run --silent metrics:factory -- --since 7d --json"), false);
  assert.equal(takesRange("x --since {since}"), false, "one placeholder is not a range");
  assert.equal(
    fillRange(command, rangeBounds(parseRangeKey("2026-12-01..2026-12-07"), NOW)),
    "npm run --silent metrics:factory -- --since 2026-12-01T00:00:00.000Z --until 2026-12-08T00:00:00.000Z --json",
  );
});
