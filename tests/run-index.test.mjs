import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN, T0, raw, resetSeq, thread } from "./fixtures.mjs";

const { MESSAGE_MAX, classifyRequester, deriveActivity, slimEvent } = await import("../src/events.ts");
const { groupRuns, runStatus, starterOf, taskKeyIn, threadIdIn } = await import("../src/runs.ts");
const { columnFor } = await import("../src/columns.ts");

const slimAll = (events, context = { hasParent: false }) => events.map((event) => slimEvent(event, context)).filter(Boolean);

// ---------- who asked for a turn ----------

test("a user request on a root thread is yours", () => {
  assert.equal(classifyRequester({ initiator: "user", source: "spawn", input: [{ text: "Build it" }] }, { hasParent: false }), "you");
  assert.equal(classifyRequester({ initiator: "user", source: "tell", input: [{ text: "steer" }] }, { hasParent: true }), "you");
});

test("an agent's spawn of a child, an agent tell and a system turn are not yours", () => {
  assert.equal(classifyRequester({ initiator: "user", source: "spawn", input: [] }, { hasParent: true }), "agent");
  assert.equal(classifyRequester({ initiator: "agent", source: "tell" }, { hasParent: true }), "agent");
  assert.equal(classifyRequester({ initiator: "system", source: "tell" }, { hasParent: false }), "system");
});

test("automations and task-comment notifications are told apart from you", () => {
  assert.equal(classifyRequester({ initiator: "user", source: "spawn", originPluginId: "automations", input: [] }, { hasParent: false }), "automation");
  assert.equal(classifyRequester({ initiator: "user", input: [{ text: "[bb automation due:auto_1]\n\nWeekly deck" }] }, { hasParent: false }), "automation");
  assert.equal(classifyRequester({ initiator: "user", input: [{ text: "New comment on task NM-12 from Peter: ok" }] }, { hasParent: false }), "notification");
});

test("slimEvent keeps only rate limits among provider errors, and drops unknown types", () => {
  resetSeq();
  assert.equal(slimEvent(raw.overloaded(T0), { hasParent: false }), null);
  assert.equal(slimEvent({ seq: 9, type: "item/completed", createdAt: T0, data: {} }, { hasParent: false }), null);
  const limit = slimEvent(raw.limit(T0, "No account. Next account is expected to be available at 2026-12-01T12:00:00.000Z (in 1 s)."), { hasParent: false });
  assert.equal(limit.type, "usage-limit");
  assert.equal(limit.until, Date.parse("2026-12-01T12:00:00.000Z"));
});

test("slimEvent keeps a bounded part of the prompt so the store never holds a whole brief", () => {
  resetSeq();
  const slim = slimEvent(raw.request(T0, { input: [{ type: "text", text: "x".repeat(50_000) }] }), { hasParent: false });
  assert.equal(slim.text.length, MESSAGE_MAX);
  assert.equal(slim.model, "claude-opus-5-5");
  assert.equal(slim.reasoning, "xhigh");
});

// ---------- turn blocks ----------

test("turns open on start and close on completion, with the requester and model of their request", () => {
  resetSeq();
  const events = slimAll([raw.request(T0), raw.started(T0 + 1000), raw.completed(T0 + 5 * MIN), raw.request(T0 + 60 * MIN, { initiator: "agent" }), raw.started(T0 + 60 * MIN), raw.completed(T0 + 70 * MIN, "failed")]);
  const { turns, firstRequest } = deriveActivity("thr_a", events, true);
  assert.equal(turns.length, 2);
  assert.deepEqual(
    turns.map((turn) => [turn.startedAt, turn.endedAt, turn.outcome, turn.requester, turn.model]),
    [
      [T0 + 1000, T0 + 5 * MIN, "completed", "you", "claude-opus-5-5"],
      [T0 + 60 * MIN, T0 + 70 * MIN, "failed", "agent", "claude-opus-5-5"],
    ],
  );
  assert.equal(firstRequest.requester, "you");
});

test("a new start with no end in between marks the last turn interrupted", () => {
  resetSeq();
  const events = slimAll([raw.started(T0), raw.started(T0 + 10 * MIN), raw.completed(T0 + 12 * MIN)]);
  const { turns } = deriveActivity("thr_a", events, true);
  assert.deepEqual(turns.map((turn) => turn.outcome), ["interrupted", "completed"]);
  assert.equal(turns[0].endedAt, T0);
});

test("an unfinished turn stays running on a working thread and is closed on a settled one", () => {
  resetSeq();
  const events = slimAll([raw.request(T0), raw.started(T0 + 1000)]);
  assert.equal(deriveActivity("thr_a", events, false).turns[0].outcome, "running");
  assert.equal(deriveActivity("thr_a", events, false).turns[0].endedAt, null);
  assert.equal(deriveActivity("thr_a", events, true).turns[0].outcome, "interrupted");
});

test("events read in any order derive the same turns", () => {
  resetSeq();
  const events = slimAll([raw.request(T0), raw.started(T0 + 1000), raw.completed(T0 + 2000)]);
  assert.deepEqual(deriveActivity("thr_a", [...events].reverse(), true), deriveActivity("thr_a", events, true));
});

// ---------- wait inputs from events ----------

test("a question is open from pending until it resolves", () => {
  resetSeq();
  const events = slimAll([raw.question(T0, "pint_1", "pending", "Merge #3789?"), raw.question(T0 + 30 * MIN, "pint_1", "resolving"), raw.question(T0 + 31 * MIN, "pint_1", "resolved"), raw.question(T0 + 40 * MIN, "pint_2", "pending")]);
  const { questions } = deriveActivity("thr_a", events, true);
  assert.deepEqual(questions, [
    { start: T0, end: T0 + 30 * MIN, prompt: "Merge #3789?" },
    { start: T0 + 40 * MIN, end: null, prompt: "Merge it?" },
  ]);
});

test("a usage limit lasts until the next turn starts, and repeats extend one stretch", () => {
  resetSeq();
  const events = slimAll([raw.started(T0), raw.limit(T0 + MIN), raw.completed(T0 + 2 * MIN, "failed"), raw.limit(T0 + 3 * MIN), raw.started(T0 + 90 * MIN), raw.completed(T0 + 95 * MIN)]);
  const { usageLimits } = deriveActivity("thr_a", events, true);
  assert.equal(usageLimits.length, 1);
  assert.equal(usageLimits[0].start, T0 + MIN);
  assert.equal(usageLimits[0].end, T0 + 90 * MIN);
});

// ---------- roots and children ----------

const desks = new Map([["thr_chief", { threadId: "thr_chief", botName: "Chief" }]]);

test("a root thread and its descendants make one run, with depths below the root", () => {
  const threads = [
    thread("thr_root", { createdAt: T0 }),
    thread("thr_build", { parentId: "thr_root", createdAt: T0 + 1 }),
    thread("thr_review", { parentId: "thr_build", createdAt: T0 + 2 }),
  ];
  const runs = groupRuns(threads, new Map());
  assert.deepEqual(runs.roots, ["thr_root"]);
  assert.deepEqual(runs.members.get("thr_root"), ["thr_root", "thr_build", "thr_review"]);
  assert.equal(runs.depthOf.get("thr_review"), 2);
});

test("a desk is no run; each child of a desk roots its own run", () => {
  const threads = [
    thread("thr_chief", { createdAt: T0 - 100 * MIN }),
    thread("thr_a", { parentId: "thr_chief", createdAt: T0 }),
    thread("thr_a_child", { parentId: "thr_a", createdAt: T0 + 1 }),
    thread("thr_b", { parentId: "thr_chief", createdAt: T0 + 10 }),
  ];
  const runs = groupRuns(threads, desks);
  assert.deepEqual(runs.roots, ["thr_b", "thr_a"], "newest first");
  assert.equal(runs.rootOf.has("thr_chief"), false);
  assert.equal(runs.rootOf.get("thr_a_child"), "thr_a");
  assert.equal(runs.depthOf.get("thr_a"), 0);
});

test("a thread whose parent the index does not hold roots its own run", () => {
  const runs = groupRuns([thread("thr_orphan", { parentId: "thr_archived_long_ago" })], new Map());
  assert.deepEqual(runs.roots, ["thr_orphan"]);
});

test("children resolve to their root whatever order the list returns them in", () => {
  const threads = [
    thread("thr_c", { parentId: "thr_b", createdAt: T0 + 2 }),
    thread("thr_b", { parentId: "thr_a", createdAt: T0 + 1 }),
    thread("thr_a", { createdAt: T0 }),
  ];
  const runs = groupRuns(threads, new Map());
  assert.equal(runs.rootOf.get("thr_c"), "thr_a");
  assert.equal(runs.depthOf.get("thr_c"), 2);
});

test("a parent cycle leaves its threads out instead of looping", () => {
  const threads = [thread("thr_x", { parentId: "thr_y" }), thread("thr_y", { parentId: "thr_x" }), thread("thr_ok")];
  const runs = groupRuns(threads, new Map());
  assert.deepEqual(runs.roots, ["thr_ok"]);
});

test("the starter is the desk, a missing parent, an automation, or you", () => {
  assert.deepEqual(starterOf({ parentId: "thr_chief", originPluginId: "bots-sidebar" }, null, desks), { kind: "desk", label: "Chief desk" });
  assert.deepEqual(starterOf({ parentId: "thr_gone", originPluginId: null }, null, desks), { kind: "thread", label: "A parent thread" });
  assert.equal(starterOf({ parentId: null, originPluginId: "automations" }, null, desks).kind, "automation");
  assert.deepEqual(starterOf({ parentId: null, originPluginId: null }, { at: T0, requester: "you", text: "" }, desks), { kind: "outside", label: "Outside intake" });
  // The Discord plugin's start record names who asked: a request typed in Discord, or sent with its `start` command (NM-3933).
  assert.deepEqual(starterOf({ parentId: null, originPluginId: "discord-notifications" }, { at: T0, requester: "you", text: "" }, desks, { name: "Avery Lane" }), { kind: "person", label: "Avery Lane" });
  // A Discord start whose record cannot say who asked is unknown, never outside intake.
  assert.equal(starterOf({ parentId: null, originPluginId: "discord-notifications" }, { at: T0, requester: "you", text: "" }, desks, { name: null }).kind, "unknown");
  // A name is read only from the Discord plugin's own starts.
  assert.equal(starterOf({ parentId: null, originPluginId: null }, { at: T0, requester: "you", text: "" }, desks, { name: "Avery Lane" }).kind, "outside");
  assert.equal(starterOf({ parentId: null, originPluginId: null }, null, desks).kind, "unknown");
});

test("run status puts your attention first, then live work, failure, the blocked label", () => {
  const base = { waitingOnYou: false, running: false, rootFailed: false, blocked: false, finished: false };
  assert.equal(runStatus({ ...base, waitingOnYou: true, running: true, rootFailed: true }), "waiting");
  assert.equal(runStatus({ ...base, running: true, blocked: true }), "running");
  assert.equal(runStatus({ ...base, rootFailed: true, blocked: true }), "failed");
  assert.equal(runStatus({ ...base, blocked: true }), "blocked");
  assert.equal(runStatus({ ...base, blocked: true, finished: true }), "complete", "finished work wins over the task's label");
  assert.equal(runStatus(base), "complete");
});

test("task keys and thread ids are read out of titles and worktree names", () => {
  assert.equal(taskKeyIn("Build the Factory plugin (NM-3430)"), "NM-3430");
  assert.equal(taskKeyIn("Weekly UI deck"), null);
  assert.equal(threadIdIn("nm-3371-thr_k6a3perpsj"), "thr_k6a3perpsj");
  assert.equal(threadIdIn("nm-2329-3759-thr_2rk4m6wvjz-final"), "thr_2rk4m6wvjz");
  assert.equal(threadIdIn("main"), null);
});

// ---------- the column mapping ----------

const seat = (overrides) => ({ depth: 1, title: "Build the ledger slice", taskLabels: [], trailStep: null, ...overrides });

test("the title's role words decide first", () => {
  assert.equal(columnFor(seat({ depth: 0, title: "Coordinate the merge queue (NM-1788)" })), "qualify");
  assert.equal(columnFor(seat({ title: "Review PR #3786 for NM-3183" })), "review");
  assert.equal(columnFor(seat({ title: "Second look at the Ledger redesign" })), "review");
  assert.equal(columnFor(seat({ title: "Rebase the Orders branch on main" })), "qualify");
});

test("words inside other words do not count", () => {
  assert.equal(columnFor(seat({ title: "Fix the preview server" })), "build");
  assert.equal(columnFor(seat({ title: "Launch five Fable roadmap leads" })), "build");
});

test("the task's labels decide next", () => {
  assert.equal(columnFor(seat({ taskLabels: ["lane:merge"] })), "qualify");
  assert.equal(columnFor(seat({ taskLabels: ["qa"] })), "review");
  assert.equal(columnFor(seat({ taskLabels: ["lane:toolsmith"] })), "build");
});

test("the Trail step at the turn splits one thread's work across columns", () => {
  assert.equal(columnFor(seat({ depth: 0, title: "Fix weekly report ingest", trailStep: "Understand" })), "lead");
  assert.equal(columnFor(seat({ depth: 0, title: "Fix weekly report ingest", trailStep: "Change" })), "build");
  assert.equal(columnFor(seat({ depth: 0, title: "Fix weekly report ingest", trailStep: "Verify" })), "qualify");
  assert.equal(columnFor(seat({ depth: 0, title: "Fix weekly report ingest", trailStep: "Code review" })), "review");
  assert.equal(columnFor(seat({ trailStep: "Understand" })), "build", "a child's early steps are its build");
});

test("with nothing else to go on, the root leads, a named coordinator leads, and other children build", () => {
  assert.equal(columnFor(seat({ depth: 0, title: "Refactor factory pattern for BB plugins" })), "lead");
  assert.equal(columnFor(seat({ title: "Coordinate UI revamp delivery (NM-1722)" })), "lead");
  assert.equal(columnFor(seat({ title: "Build the Factory plugin (NM-3430)" })), "build");
});
