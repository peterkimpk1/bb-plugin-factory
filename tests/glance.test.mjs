// A run readable at a glance (FV-21): Blocked and Failed say why and since
// when, a coordinator is not a run, and a status line leads with what needs
// Peter.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN, T0, raw, resetSeq, thread } from "./fixtures.mjs";

const { latestBlockedNote } = await import("../src/blocked.ts");
const { deriveActivity, slimEvent } = await import("../src/events.ts");
const { buildIndex, listRuns, summarize } = await import("../src/view.ts");
const { coordinatorLine, listOrder, scopeRuns, statusCounts, statusLine } = await import("../src/ui/glance.ts");

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (at) => new Date(at).toISOString();

function snapshot(overrides) {
  return {
    now: T0 + 10 * HOUR,
    threads: [],
    activities: new Map(),
    desks: new Map(),
    projectNames: new Map([["proj_npi", "npi-manager"]]),
    hostNames: new Map(),
    trail: new Map(),
    openDecisions: [],
    blockedKeys: new Set(),
    blockedNotes: new Map(),
    prs: new Map(),
    taskLabels: new Map(),
    ...overrides,
  };
}

test("the latest Blocked: comment gives the reason: its first line, bold or not", () => {
  const note = latestBlockedNote([
    { body: "Blocked: waiting on the copy deck", createdAt: iso(T0) },
    { body: "**Blocked:** waiting on legal\nThey answer on Fridays.", createdAt: iso(T0 + HOUR) },
    { body: "Unblocked the build; Blocked: is gone", createdAt: iso(T0 + 2 * HOUR) },
  ]);
  assert.deepEqual(note, { at: T0 + HOUR, line: "waiting on legal" });
  assert.equal(latestBlockedNote([{ body: "Picked this up again.", createdAt: iso(T0) }]), null);
  assert.equal(latestBlockedNote([]), null);
});

test("a blocked run shows its age and reason; a blocked run with no comment says so", () => {
  const root = thread("thr_root", { title: "Publish the fork (NM-3430)" });
  const noted = buildIndex(snapshot({ threads: [root], blockedKeys: new Set(["NM-3430"]), blockedNotes: new Map([["NM-3430", { at: T0 + HOUR, line: "waiting on legal" }]]) }));
  const run = summarize(noted, "thr_root");
  assert.equal(run.status, "blocked");
  assert.equal(run.statusReason, "waiting on legal");
  assert.equal(run.since, T0 + HOUR);
  assert.equal(statusLine(run, T0 + 3 * DAY + HOUR), "Blocked for 3d · waiting on legal");

  const silent = summarize(buildIndex(snapshot({ threads: [root], blockedKeys: new Set(["NM-3430"]) })), "thr_root");
  assert.equal(silent.status, "blocked");
  assert.equal(silent.since, null);
  assert.equal(silent.statusReason, "No Blocked: comment on NM-3430");
  assert.equal(statusLine(silent, T0 + DAY), "No Blocked: comment on NM-3430");
});

test("a failed run shows its last error's first line and how long ago it failed", () => {
  resetSeq();
  const root = thread("thr_root", { title: "Try the deploy dry run" });
  const failedTurn = { seq: 99, type: "turn/completed", createdAt: T0 + 2 * HOUR, data: { status: "failed", error: { message: "Provider error: 529 overloaded\nRetry after a minute." } } };
  const events = [raw.request(T0), raw.started(T0), raw.completed(T0 + HOUR), raw.request(T0 + HOUR), raw.started(T0 + HOUR), failedTurn];
  const activity = deriveActivity("thr_root", events.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean), true);
  const run = summarize(buildIndex(snapshot({ threads: [root], activities: new Map([["thr_root", activity]]) })), "thr_root");
  assert.equal(run.status, "failed");
  assert.equal(run.statusReason, "Provider error: 529 overloaded");
  assert.equal(run.since, T0 + 2 * HOUR);
  assert.equal(statusLine(run, T0 + 2 * DAY + 2 * HOUR), "Failed 2 days ago · Provider error: 529 overloaded");
});

test("Failed and Blocked read oldest first; the rest newest first", () => {
  const run = (rootId, startedAt, since) => ({ rootId, startedAt, since });
  const blocked = [run("a", T0, T0 + 5 * HOUR), run("b", T0 + HOUR, T0 + HOUR), run("c", T0 + 2 * HOUR, null)];
  assert.deepEqual([...blocked].sort(listOrder("blocked")).map((entry) => entry.rootId), ["b", "c", "a"], "by when it entered the state, its start when unknown");
  assert.deepEqual([...blocked].sort(listOrder(null)).map((entry) => entry.rootId), ["c", "b", "a"]);
});

test("a coordinator is excluded from the Running count", () => {
  resetSeq();
  // A standing coordinator: eight children over three days, the newest still working.
  const children = Array.from({ length: 8 }, (_, n) =>
    thread(`thr_item${n}`, { parentId: "thr_queue", title: `Merge PR ${n}`, createdAt: T0 + n * 9 * HOUR, status: n === 7 ? "active" : "idle" }),
  );
  const queue = thread("thr_queue", { title: "Merge queue", status: "active", createdAt: T0 - HOUR });
  const lone = thread("thr_lone", { title: "Fix ingest", status: "active", createdAt: T0 });
  const index = buildIndex(snapshot({ now: T0 + 4 * DAY, threads: [queue, lone, ...children] }));
  const runs = listRuns(index);
  const coordinator = runs.find((run) => run.rootId === "thr_queue");
  assert.equal(coordinator.workItems, 8, "the queue is a standing coordinator");
  const counted = scopeRuns(runs, false);
  assert.ok(!counted.some((run) => run.rootId === "thr_queue"), "the coordinator is not a run in the list");
  assert.equal(statusCounts(counted).get("running"), 2, "the lone run and the working item, not the coordinator");
});

test("the status line of a run that needs Peter says so first", () => {
  resetSeq();
  const root = thread("thr_root", { title: "Fix ingest" });
  const child = thread("thr_child", { parentId: "thr_root", title: "Build the fix", hasPendingInteraction: true, status: "active" });
  const question = raw.question(T0 + HOUR, "int_1", "pending");
  const activity = deriveActivity("thr_child", [slimEvent(question, { hasParent: true })].filter(Boolean), false);
  const run = summarize(buildIndex(snapshot({ threads: [root, child], activities: new Map([["thr_child", activity]]) })), "thr_root");
  assert.equal(run.status, "waiting");
  assert.equal(statusLine(run, T0 + HOUR + 12 * MIN), "A question in Build the fix · for 12m");

  // A coordinator's line: who needs Peter, then what works, then failures, then the count.
  const items = [{ status: "waiting" }, { status: "waiting" }, { status: "running" }, ...Array(8).fill({ status: "failed" }), { status: "blocked" }, { status: "complete" }];
  assert.equal(coordinatorLine(items, 81), "2 need you · 1 working · 8 failed · 1 blocked · 81 work items");
  assert.equal(coordinatorLine([{ status: "failed" }, { status: "complete" }], 5), "Nothing working · 1 failed · 5 work items");
});
