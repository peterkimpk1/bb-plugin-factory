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
