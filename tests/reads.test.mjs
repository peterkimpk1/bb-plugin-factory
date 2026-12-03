// The pages' kept reads: a page seen before paints its last answer at once,
// then takes the server's answer only when it differs from what is on screen.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const { READS_KEPT, READ_CHARS_KEPT, failRead, forgetReads, keepRead, keptCount, openRead, readText, settleRead } = await import("../src/ui/reads.ts");

const run = (title, turns, now = 1_000) => ({ now, summary: { title }, blocks: Array.from({ length: turns }, (_, index) => ({ id: `b${index}`, start: index * 60_000, end: index * 60_000 + 30_000 })) });

beforeEach(() => forgetReads());

test("a page seen before paints its kept answer at once, then takes the server's newer one", () => {
  const key = "run_detail:thr_a:null:null:null";
  const first = openRead(key, null);
  assert.equal(first.data, undefined);
  assert.equal(first.loading, true, "never read: the page waits for the server");
  const answered = settleRead(first, key, run("Coordinate", 3));
  assert.equal(answered.data.blocks.length, 3);

  // The page closes; opening it again paints the kept answer before any request.
  const again = openRead(key, null);
  assert.equal(again.loading, false);
  assert.deepEqual(again.data, run("Coordinate", 3));
  // The check with the server that follows every kept paint brings a fourth turn.
  const reconciled = settleRead(again, key, run("Coordinate", 4, 2_000));
  assert.notEqual(reconciled, again);
  assert.equal(reconciled.data.blocks.length, 4);
  assert.equal(openRead(key, null).data.blocks.length, 4, "the newer answer is the one kept");
});

test("a change signal whose answer changes nothing on screen keeps the same state, so React skips the render", () => {
  const key = "run_detail:thr_a:null:null:null";
  const shown = settleRead(openRead(key, null), key, run("Coordinate", 300));
  // Same data, a later server clock: nothing the page draws differs.
  const after = settleRead(shown, key, run("Coordinate", 300, 9_000));
  assert.equal(after, shown, "the same object: setState bails out and the timeline does not re-render");
  // A real change is shown.
  assert.notEqual(settleRead(shown, key, run("Coordinate", 301, 9_000)), shown);
});

test("the server's clock alone does not make two answers differ; any other field does", () => {
  assert.equal(readText({ now: 1, a: [1, 2] }), readText({ now: 2, a: [1, 2] }));
  assert.notEqual(readText({ now: 1, window: { until: 1 } }), readText({ now: 2, window: { until: 2 } }));
  assert.equal(readText(null), "null");
});

test("a new key keeps showing the old answer until its own arrives, unless one is kept", () => {
  const runs = "run_detail:thr_a:null:null:null";
  const agent = "run_detail:thr_a:null:thr_b:null";
  const shown = settleRead(openRead(runs, null), runs, run("Coordinate", 3));
  const switching = openRead(agent, shown);
  assert.equal(switching.loading, true);
  assert.equal(switching.data, shown.data, "the page does not blank while the agent's answer is on its way");
  // An answer for a key the page has left is kept for later, not shown.
  const late = settleRead(switching, runs, run("Coordinate", 5));
  assert.equal(late, switching);
  assert.equal(openRead(runs, null).data.blocks.length, 5);
  // Once the agent's answer is kept, switching to it paints at once.
  settleRead(switching, agent, run("Coordinate", 3));
  assert.equal(openRead(agent, shown).loading, false);
});

test("a failed check keeps the last good answer on screen and says why", () => {
  const key = "runs_list";
  const shown = settleRead(openRead(key, null), key, { now: 1, runs: [1, 2] });
  const failed = failRead(shown, key, new Error("bb did not respond"));
  assert.deepEqual(failed.data, { now: 1, runs: [1, 2] });
  assert.equal(failed.error, "bb did not respond");
  assert.equal(failRead(failed, key, new Error("bb did not respond")), failed);
  const recovered = settleRead(failed, key, { now: 2, runs: [1, 2] });
  assert.equal(recovered.error, null);
  assert.deepEqual(recovered.data, { now: 1, runs: [1, 2] }, "same data: the object on screen stays");
});

test("what is kept is bounded by count and by size, the least recently read dropped first", () => {
  for (let index = 0; index < READS_KEPT + 10; index += 1) keepRead(`k${index}`, { value: index, text: String(index) });
  assert.equal(keptCount().entries, READS_KEPT);
  assert.equal(openRead("k0", null).loading, true, "the oldest went first");
  assert.equal(openRead(`k${READS_KEPT + 9}`, null).loading, false);

  forgetReads();
  const big = "x".repeat(Math.floor(READ_CHARS_KEPT / 3));
  keepRead("a", { value: 1, text: big });
  keepRead("b", { value: 2, text: big });
  openRead("a", null); // read recently: b is now the oldest
  keepRead("c", { value: 3, text: big });
  keepRead("d", { value: 4, text: big });
  assert.ok(keptCount().chars <= READ_CHARS_KEPT);
  assert.equal(openRead("b", null).loading, true);
  assert.equal(openRead("d", null).loading, false);
  keepRead("huge", { value: 5, text: "x".repeat(READ_CHARS_KEPT + 1) });
  assert.equal(openRead("huge", null).loading, true, "an answer larger than the whole budget is not kept");
});
