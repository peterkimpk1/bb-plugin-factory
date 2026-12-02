// A refetch shares every part of the answer that did not change, so the
// memoized rows (timeline blocks, conversation lines, Runs rows) render again
// only when theirs did. And a refresh of the data keeps the reader's place:
// the draft in the message box, and the block at the top of the timeline.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { MIN, T0 } from "./fixtures.mjs";

const { shareEqual } = await import("../src/ui/share.ts");
const { forgetReads, openRead, settleRead } = await import("../src/ui/reads.ts");
const { SCROLL_SCALE, layoutTimeline, mergeSpans, scrollShift } = await import("../src/timeline.ts");
const { createComposer } = await import("../src/ui/composer.ts");

const HOUR = 60 * MIN;
const block = (n, start, end = start + 10 * MIN) => ({ id: `thr_a:${n}`, threadId: n % 3 === 0 ? "thr_b" : "thr_a", column: n % 2 === 0 ? "build" : "review", kind: "turn", start, end, tone: end === null ? "running" : "done", title: `Turn ${n}`, detail: "", leaseWaitMs: null });
/** A run's answer as the server sends it: the latest span ends now, so `now` and `window.until` move on every answer. */
const answer = (blocks, now) => ({ now, summary: { rootId: "thr_a", title: "Run" }, agents: [{ threadId: "thr_a", title: "Lead" }], blocks, gaps: [], window: { since: now - 24 * 60 * MIN, until: now, latest: true }, conversation: { threadId: "thr_a", rows: [{ kind: "message", seq: 1, at: T0, text: "Go" }], latest: true } });
const json = (value) => JSON.parse(JSON.stringify(value));

beforeEach(() => forgetReads());

test("a deep-equal answer comes back as the previous object; a changed one shares every part that did not change", () => {
  const previous = answer([block(1, T0), block(2, T0 + 20 * MIN)], T0 + HOUR);
  assert.equal(shareEqual(previous, json(previous)), previous);
  const next = json(previous);
  next.blocks[1].tone = "failed";
  const shared = shareEqual(previous, next);
  assert.notEqual(shared, previous);
  assert.equal(shared.blocks[0], previous.blocks[0]);
  assert.notEqual(shared.blocks[1], previous.blocks[1]);
  assert.equal(shared.blocks[1].tone, "failed");
  assert.equal(shared.agents, previous.agents);
  assert.equal(shared.conversation, previous.conversation);
  assert.deepEqual(shared, next, "sharing never changes a value");
});

test("items that moved in a list keep their objects: matched by id, not by place", () => {
  const previous = [block(1, T0), block(2, T0 + 20 * MIN), block(3, T0 + 40 * MIN)];
  // The span moved on: the oldest block left, a new one came.
  const next = json([previous[1], previous[2], block(4, T0 + 60 * MIN)]);
  const shared = shareEqual(previous, next);
  assert.equal(shared[0], previous[1]);
  assert.equal(shared[1], previous[2]);
  assert.deepEqual(shared, next);
});

test("a change signal that moves only the clock re-renders no timeline block: its lists keep their objects", () => {
  const key = "run_detail:thr_a:null:null:null";
  const blocks = Array.from({ length: 300 }, (_, n) => block(n, T0 + n * 20 * MIN));
  const shown = settleRead(openRead(key, null), key, answer(blocks, T0 + 7000 * MIN));
  // The next answer: same turns, a later clock, so a later `window.until`.
  const after = settleRead(shown, key, json(answer(blocks, T0 + 7001 * MIN)));
  assert.notEqual(after, shown, "the span's end moved, so the page does render");
  assert.equal(after.data.blocks, shown.data.blocks, "but the blocks are the same objects");
  assert.equal(after.data.conversation, shown.data.conversation);
  // The timeline merges one span into its own lists and lays them out again with the new clock;
  // with nothing running, every laid-out block keeps its object, so each memoized mark skips.
  assert.equal(mergeSpans([after.data]).blocks, shown.data.blocks);
  const before = layoutTimeline(shown.data.blocks, shown.data.gaps, { now: shown.data.now, ...SCROLL_SCALE });
  const later = shareEqual(before, layoutTimeline(after.data.blocks, after.data.gaps, { now: after.data.now, ...SCROLL_SCALE }));
  assert.equal(later, before);
});

test("a refresh keeps the block at the top of the view where it was when the span moves on", () => {
  const blocks = Array.from({ length: 40 }, (_, n) => block(n, T0 + n * 30 * MIN));
  const before = layoutTimeline(blocks, [], { now: T0 + 40 * 30 * MIN, ...SCROLL_SCALE });
  const reading = before.blocks.find((entry) => entry.id === "thr_a:20");
  // The oldest two blocks leave the span and two new ones arrive: everything below moves up.
  const moved = [...blocks.slice(2), block(40, T0 + 40 * 30 * MIN), block(41, T0 + 41 * 30 * MIN)];
  const after = layoutTimeline(moved, [], { now: T0 + 42 * 30 * MIN, ...SCROLL_SCALE });
  const shift = scrollShift(before, after, reading.top);
  const now = after.blocks.find((entry) => entry.id === "thr_a:20");
  assert.ok(shift < 0, "the content moved up");
  assert.equal(reading.top + shift, now.top, "scrolling by the shift leaves the block being read where it was");
  // An earlier span loading above moves it down instead, by the height it adds.
  const earlier = [block(-2, T0 - 60 * MIN), block(-1, T0 - 30 * MIN), ...blocks];
  const loaded = layoutTimeline(earlier, [], { now: T0 + 40 * 30 * MIN, ...SCROLL_SCALE });
  assert.equal(reading.top + scrollShift(before, loaded, reading.top), loaded.blocks.find((entry) => entry.id === "thr_a:20").top);
  // Nothing changed: nothing moves.
  assert.equal(scrollShift(before, before, reading.top), 0);
});

test("a draft in the message box survives a refresh of the data", async () => {
  const sends = [];
  const composer = createComposer({ send: async (args) => (sends.push(args), { delivery: "sent" }), newKey: () => "k", now: () => 1_000 });
  composer.edit("thr_a", "Lead", "Half a thought");
  // A change signal brings the conversation again, with a new reply in it.
  composer.reconcile("thr_a", [{ at: T0, fromPeter: true, text: "Go", cut: false }]);
  composer.reconcile("thr_a", [{ at: T0, fromPeter: true, text: "Go", cut: false }, { at: T0 + MIN, fromPeter: false, text: "Done", cut: false }]);
  assert.equal(composer.draft("thr_a").text, "Half a thought");
  assert.equal(composer.draft("thr_a").state.kind, "editing");
  assert.equal(sends.length, 0);
});
