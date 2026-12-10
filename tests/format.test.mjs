// The pages' times: one formatter each, built once, with the same output as
// the Date methods they replaced.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { clock, dateTime, shortDay } = await import("../src/ui/format.ts");

test("clock, dateTime and shortDay read exactly as the Date methods they replaced", () => {
  const start = Date.UTC(2026, 0, 1, 0, 7);
  for (let index = 0; index < 400; index += 1) {
    const at = start + index * 37 * 60 * 60_000 + index * 61_000;
    assert.equal(clock(at), new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    assert.equal(dateTime(at), new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
    const day = new Date(at).toISOString().slice(0, 10);
    assert.equal(shortDay(day), new Date(`${day}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" }));
  }
  assert.equal(shortDay("not a day"), "not a day");
});

test("spending reads in dollars, short counts and percentages", async () => {
  const { compactCount, percent, usd } = await import("../src/ui/format.ts");
  assert.deepEqual([usd(0), usd(0.4213), usd(24.238), usd(1284.6), usd(null)], ["$0.00", "$0.42", "$24.24", "$1,285", "–"]);
  assert.deepEqual([compactCount(980), compactCount(12_400), compactCount(3_150_014_299), compactCount(412_000_000)], ["980", "12.4K", "3.2B", "412M"]);
  assert.deepEqual([percent(0.7069), percent(0.0377), percent(0.07), percent(0), percent(1), percent(null)], ["71%", "3.8%", "7%", "0%", "100%", "–"]);
});
