// The conversation pane's rows, derived from the index: who sent each
// message, the closing reply only, clipping, an open turn, paging, and the
// redaction of anything the index stores.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN, T0, raw, resetSeq } from "./fixtures.mjs";

const { MESSAGE_MAX, closingReply, slimEvent } = await import("../src/events.ts");
const { PREVIEW_CHARS, PREVIEW_LINES, ROWS_PAGE, clip, conversationPage } = await import("../src/messages.ts");
const { redact } = await import("../src/redact.ts");

const slim = (events, hasParent = true) => events.map((event) => slimEvent(event, { hasParent })).filter((event) => event !== null);
const item = (seq, at, payload, extra = {}) => ({ seq, type: "item/completed", createdAt: at, data: { item: payload, ...extra } });
const CONTEXT = { parentId: "thr_parent", titleOf: (id) => ({ thr_parent: "Coordinate the merge queue", thr_peer: "Review the NM-3412 diff" })[id] ?? null, working: false, before: null, moreBefore: false };
const page = (events, replies = new Map(), context = {}) => conversationPage("thr_agent", slim(events), replies, { ...CONTEXT, ...context });

test("each message is labelled with who sent it", () => {
  resetSeq();
  const { conversation } = page([
    raw.request(T0, { initiator: "user", source: "spawn", input: [{ type: "text", text: "Build the run index." }] }),
    raw.request(T0 + MIN, { initiator: "user", source: "composer", input: [{ type: "text", text: "Also cover archived threads." }] }),
    raw.request(T0 + 2 * MIN, { initiator: "agent", senderThreadId: "thr_peer", input: [{ type: "text", text: "[bb message from thread:thr_peer]\n\nTwo findings on the diff." }] }),
    raw.request(T0 + 3 * MIN, { initiator: "system", input: [{ type: "text", text: "Your usage window reset." }] }),
    raw.request(T0 + 4 * MIN, { initiator: "user", input: [{ type: "text", text: "New comment on task NM-3412 from Peter: ship it" }] }),
    raw.request(T0 + 5 * MIN, { initiator: "user", originPluginId: "automations", input: [{ type: "text", text: "Nightly check" }] }),
    raw.request(T0 + 6 * MIN, { initiator: "agent", senderThreadId: "thr_parent", input: [{ type: "text", text: "Go ahead." }] }),
  ]);
  const messages = conversation.rows.filter((row) => row.kind === "message");
  assert.deepEqual(
    messages.map((row) => [row.from.label, row.preview]),
    [
      ["Parent agent", "Build the run index."],
      ["Peter", "Also cover archived threads."],
      ["Review the NM-3412 diff", "Two findings on the diff."],
      ["BB", "Your usage window reset."],
      ["BB", "New comment on task NM-3412 from Peter: ship it"],
      ["Automation", "Nightly check"],
      ["Parent agent", "Go ahead."],
    ],
  );
  assert.equal(messages[2].from.threadId, "thr_peer");
});

test("a turn shows its closing reply only: no subagent message, no intermediate one, nothing from an earlier turn", () => {
  const items = [
    item(40, T0 + 9 * MIN, { type: "commandExecution", command: "npm test", aggregatedOutput: "ok" }),
    item(39, T0 + 8 * MIN, { type: "agentMessage", id: "i3", text: "A subagent's report." }, { parentToolCallId: "tool_1" }),
    item(38, T0 + 7 * MIN, { type: "agentMessage", id: "i2", text: "Done: 9 targeted tests pass." }),
    item(30, T0 + 6 * MIN, { type: "agentMessage", id: "i1", text: "Running the tests now." }),
    item(10, T0, { type: "agentMessage", id: "i0", text: "The previous turn's reply." }),
  ];
  assert.deepEqual(closingReply(items, 20), { at: T0 + 7 * MIN, text: "Done: 9 targeted tests pass." });
  // A turn whose own items hold no agent message has no closing reply, even when an earlier turn's is in reach.
  assert.equal(closingReply(items.slice(0, 2).concat(items[4]), 20), null);
});

test("finished turns show the stored reply, a pending one until read, and failures without a reply", () => {
  resetSeq();
  const events = [
    raw.request(T0), raw.started(T0 + MIN), raw.completed(T0 + 10 * MIN),
    raw.request(T0 + 20 * MIN), raw.started(T0 + 21 * MIN), raw.completed(T0 + 30 * MIN),
    raw.request(T0 + 40 * MIN), raw.started(T0 + 41 * MIN), raw.completed(T0 + 50 * MIN, "failed"),
  ];
  const ends = slim(events).filter((event) => event.type === "turn-completed").map((event) => event.seq);
  const replies = new Map([
    [ends[0], { at: T0 + 9 * MIN, text: "Mapped every failure to one shape." }],
    [ends[2], { at: 0, text: null }],
  ]);
  const { conversation, missing } = page(events, replies);
  assert.deepEqual(
    conversation.rows.map((row) => row.kind),
    ["message", "reply", "message", "reply-pending", "message", "ended"],
  );
  assert.equal(conversation.rows[1].preview, "Mapped every failure to one shape.");
  assert.deepEqual(missing, [{ startSeq: ends[1] - 1, endSeq: ends[1] }], "the unread reply goes to the service");
});

test("a turn in progress shows a working line; a settled thread's open turn reads as interrupted", () => {
  resetSeq();
  const events = [raw.request(T0), raw.started(T0 + MIN)];
  assert.deepEqual(page(events, new Map(), { working: true }).conversation.rows.at(-1), { kind: "working", seq: 2, at: T0 + MIN });
  assert.equal(page(events, new Map(), { working: false }).conversation.rows.at(-1).kind, "ended");
});

test("a row is the message's first paragraph, clipped to a few lines, with the rest behind a click", () => {
  assert.deepEqual(clip("Short and whole."), { preview: "Short and whole.", text: null, cut: false });

  const two = "First paragraph.\n\nSecond paragraph with detail.";
  assert.deepEqual(clip(two), { preview: "First paragraph.", text: two, cut: false });

  const lines = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n");
  assert.equal(clip(lines).preview.split("\n").length, PREVIEW_LINES);

  const long = "word ".repeat(200).trim();
  const clipped = clip(long);
  assert.ok(clipped.preview.length <= PREVIEW_CHARS + 1 && clipped.preview.endsWith("…"));
  assert.equal(clipped.text, long);

  // The index keeps at most MESSAGE_MAX of a message; one cut there says so.
  const huge = "x".repeat(MESSAGE_MAX * 3);
  const stored = slimEvent(raw.request(T0, { input: [{ type: "text", text: huge }] }), { hasParent: false });
  assert.equal(stored.text.length, MESSAGE_MAX);
  assert.equal(clip(stored.text).cut, true);
});

test("the pane holds a page of the latest rows, and Earlier pages back", () => {
  resetSeq();
  const events = [];
  for (let turn = 0; turn < ROWS_PAGE; turn += 1) {
    events.push(raw.request(T0 + turn * 10 * MIN, { input: [{ type: "text", text: `message ${turn}` }] }), raw.started(T0 + turn * 10 * MIN + MIN), raw.completed(T0 + turn * 10 * MIN + 5 * MIN));
  }
  const ends = slim(events).filter((event) => event.type === "turn-completed").map((event) => event.seq);
  const replies = new Map(ends.map((seq, turn) => [seq, { at: T0, text: `reply ${turn}` }]));
  const latest = page(events, replies).conversation;
  assert.equal(latest.rows.length, ROWS_PAGE);
  assert.equal(latest.rows.at(-1).preview, `reply ${ROWS_PAGE - 1}`);
  assert.equal(latest.earlier, latest.rows[0].seq);
  assert.equal(latest.latest, true);

  const older = page(slim(events).filter((event) => event.seq < latest.earlier).map((event) => events.find((entry) => entry.seq === event.seq)), replies, { before: latest.earlier });
  assert.equal(older.conversation.latest, false);
  assert.equal(older.conversation.rows.at(-1).seq < latest.earlier, true);
  assert.equal(older.conversation.earlier, null, "nothing before the first message");
});

test("credentials are redacted from anything the index stores", () => {
  const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  assert.equal(redact(`token: ${secret}`), "token: [redacted]");
  assert.equal(redact("Authorization: Bearer abcdefghijklmnop1234"), "Authorization: Bearer [redacted]");
  assert.equal(redact("postgres://app:hunter2hunter2@db.example.com/x"), "postgres://app:[redacted]@db.example.com/x");
  assert.equal(redact("sk-ant-api03-" + "Z".repeat(40)), "[redacted]");
  assert.equal(redact("Nothing to hide in NM-3412 or #2871."), "Nothing to hide in NM-3412 or #2871.");

  const request = slimEvent(raw.request(T0, { input: [{ type: "text", text: `Use ${secret} to push.` }] }), { hasParent: false });
  assert.equal(request.text, "Use [redacted] to push.");
  const reply = closingReply([item(5, T0, { type: "agentMessage", id: "i", text: `password=${"p".repeat(12)} is set` })], 0);
  assert.equal(reply.text, "password=[redacted] is set");
});

test("a BB system message drops its marker, and a mentioned thread reads as its title", () => {
  resetSeq();
  const { conversation } = page([
    raw.request(T0, { initiator: "system", input: [{ type: "text", text: "[bb system]\n\n@thread:thr_peer failed.\n\nReview the thread before deciding next steps." }] }),
    raw.request(T0 + MIN, { initiator: "system", input: [{ type: "text", text: "[bb system]\n\n@thread:thr_gone#msg=12 needs help." }] }),
  ]);
  const [failed, help] = conversation.rows;
  assert.equal(failed.from.label, "BB");
  assert.equal(failed.preview, "Review the NM-3412 diff failed.");
  assert.equal(failed.text, "Review the NM-3412 diff failed.\n\nReview the thread before deciding next steps.");
  assert.equal(help.preview, "@thread:thr_gone#msg=12 needs help.", "an unknown thread keeps its mention");
});
