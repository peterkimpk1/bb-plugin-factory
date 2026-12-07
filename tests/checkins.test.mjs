// The Runs page's check-ins (NM-3436): Needs you, Stalled and Last 24 hours
// replace Chief's three daily check-ins. Each filter's rule on fixture data,
// the 24-hour edge, how the service joins task facts to the index, and the
// control that switches between them.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MIN, T0, raw, resetSeq, thread } from "./fixtures.mjs";

const { DAY_MS, dueLabel, isStalledRun, isStalledTask, lastDay, needsYou, runMoves, selectCheckIns, stalled } = await import("../src/checkins.ts");
const { askerIn, buildCheckIns, gateFor, statusChangeIn } = await import("../src/checkin-facts.ts");
const { NO_CHECK_INS } = await import("../src/contract.ts");
const { deriveActivity, slimEvent } = await import("../src/events.ts");
const { buildIndex, listRuns } = await import("../src/view.ts");
const { CheckInBar } = await import("../src/ui/checkin-bar.ts");
const { parseRoute, routePath } = await import("../src/ui/routes.ts");

const HOUR = 60 * MIN;
const NOW = T0 + 10 * DAY_MS;

function run(rootId, overrides = {}) {
  return {
    rootId,
    title: rootId,
    taskKey: null,
    projectId: "proj_npi",
    projectName: "npi-manager",
    hostLabel: null,
    startedAt: NOW - 3 * DAY_MS,
    lastActiveAt: NOW - 2 * DAY_MS,
    lastEventAt: NOW - 2 * DAY_MS,
    starter: { kind: "you" },
    status: "complete",
    statusReason: null,
    since: null,
    failedAt: null,
    endedAt: NOW - 2 * DAY_MS,
    threadCount: 1,
    stage: null,
    pr: null,
    workItems: null,
    partOf: null,
    outcome: "ended",
    reviewRounds: 0,
    seats: [],
    ...overrides,
  };
}

const watched = (key, overrides = {}) => ({ key, title: key, updatedAt: NOW - 3 * DAY_MS, threads: [], gate: null, runRootId: null, ...overrides });
const attached = (threadId, movedAt, overrides = {}) => ({ threadId, title: threadId, live: false, archived: false, movedAt, ...overrides });
const checkIns = (overrides) => ({ ...NO_CHECK_INS, gatesKnown: true, ...overrides });

// ---------- Stalled ----------

test("Stalled: an in-progress task is stalled once every thread has been quiet 24 hours, at exactly 24 hours too", () => {
  const at = (ms) => watched("NM-1", { threads: [attached("thr_a", NOW - ms)] });
  assert.equal(isStalledTask(at(DAY_MS), NOW), true, "exactly 24 hours is stalled");
  assert.equal(isStalledTask(at(DAY_MS - 1), NOW), false, "a millisecond short is not");
  assert.equal(isStalledTask(at(3 * DAY_MS), NOW), true);
});

test("Stalled: idle and archived threads both count as quiet; any live thread keeps the task off", () => {
  const old = NOW - 2 * DAY_MS;
  assert.equal(isStalledTask(watched("NM-1", { threads: [attached("thr_a", old), attached("thr_b", old, { archived: true })] }), NOW), true);
  assert.equal(isStalledTask(watched("NM-1", { threads: [attached("thr_a", old), attached("thr_b", old, { live: true })] }), NOW), false, "a live thread");
  // The newest thread decides: one archived long ago does not make a task that moved today stall.
  assert.equal(isStalledTask(watched("NM-1", { threads: [attached("thr_a", NOW - HOUR), attached("thr_b", old, { archived: true })] }), NOW), false);
});

test("Stalled: a task's own update counts as moving, so a task reopened today with an old idle thread is not stalled", () => {
  const old = attached("thr_a", NOW - 3 * DAY_MS);
  assert.equal(isStalledTask(watched("NM-1", { threads: [old], updatedAt: NOW - HOUR }), NOW), false, "reopened an hour ago");
  assert.equal(isStalledTask(watched("NM-1", { threads: [old], updatedAt: NOW - DAY_MS }), NOW), true, "updated exactly 24 hours ago");
  assert.equal(isStalledTask(watched("NM-1", { threads: [attached("thr_a", NOW - HOUR)], updatedAt: NOW - 3 * DAY_MS }), NOW), false, "a thread moved an hour ago");
});

test("Stalled: a task with a wake gate is not stalled; a task with no thread goes by its own last update", () => {
  const old = NOW - 2 * DAY_MS;
  assert.equal(isStalledTask(watched("NM-1", { threads: [attached("thr_a", old)], gate: "Wake thr_a: NM-1 handoff" }), NOW), false);
  assert.equal(isStalledTask(watched("NM-1", { updatedAt: NOW - DAY_MS }), NOW), true, "no thread, untouched for exactly 24 hours");
  assert.equal(isStalledTask(watched("NM-1", { updatedAt: NOW - HOUR }), NOW), false);
});

test("Stalled: a gate counts for the thread it wakes, never for the task or thread its condition names", () => {
  const threads = new Set(["thr_abc123"]);
  const gate = (name, targetThreadId = null) => [{ name, mode: targetThreadId === null ? "script" : "agent", targetThreadId }];
  assert.equal(gateFor(threads, gate("Wake thr_abc123: lease free")), "Wake thr_abc123: lease free");
  assert.equal(gateFor(threads, gate("Weekly check-in", "thr_abc123")), "Weekly check-in", "an agent gate re-prompts the thread");
  assert.equal(gateFor(threads, gate("Wake thr_zzz: thread-idle thr_abc123")), null, "the condition names the thread; the gate wakes thr_zzz");
  assert.equal(gateFor(threads, gate("Wake thr_abc1234: lease free")), null, "another thread that starts the same");
  assert.equal(gateFor(threads, gate("Check thr_abc123 nightly")), null, "not a wake gate's name");
  assert.equal(gateFor(threads, null), null, "gates unread");
});

test("Stalled: a task that is only a gate's condition stays eligible; the task whose thread the gate wakes is gated", () => {
  const index = buildIndex(snapshot({ threads: [thread("thr_waiter"), thread("thr_builder")] }));
  const lead = (threadId) => ({ threadId, title: threadId, liveStatus: "idle", updatedAt: NOW - 3 * DAY_MS });
  const joined = buildCheckIns(index, [], {
    decisions: [],
    statusMoves: [],
    gates: [{ name: "Wake thr_waiter: task-done NM-12", mode: "script", targetThreadId: null }],
    inProgress: [
      { key: "NM-12", title: "The prerequisite", updatedAt: NOW - 3 * DAY_MS, threads: [lead("thr_builder")] },
      { key: "NM-13", title: "Waits on NM-12", updatedAt: NOW - 3 * DAY_MS, threads: [lead("thr_waiter")] },
    ],
  });
  const task = (key) => joined.inProgress.find((entry) => entry.key === key);
  assert.equal(task("NM-12").gate, null);
  assert.equal(isStalledTask(task("NM-12"), NOW), true, "nothing wakes NM-12's thread");
  assert.equal(task("NM-13").gate, "Wake thr_waiter: task-done NM-12");
  assert.equal(isStalledTask(task("NM-13"), NOW), false);
});

test("Stalled: a run working or blocked with no new event for 24 hours, at exactly 24 hours too", () => {
  assert.equal(isStalledRun({ status: "running", lastEventAt: NOW - DAY_MS }, NOW), true);
  assert.equal(isStalledRun({ status: "running", lastEventAt: NOW - DAY_MS + 1 }, NOW), false);
  assert.equal(isStalledRun({ status: "blocked", lastEventAt: NOW - 2 * DAY_MS }, NOW), true);
  for (const status of ["waiting", "failed", "complete"]) assert.equal(isStalledRun({ status, lastEventAt: NOW - 2 * DAY_MS }, NOW), false, status);
});

test("Stalled lists tasks then runs, quiet longest first, and a run a stalled task links to only once", () => {
  const runs = [
    run("thr_r1", { status: "running", lastEventAt: NOW - 2 * DAY_MS }),
    run("thr_r2", { status: "blocked", lastEventAt: NOW - 5 * DAY_MS }),
    run("thr_r3", { status: "running", lastEventAt: NOW - HOUR }),
    run("thr_r4", { status: "running", lastEventAt: NOW - 3 * DAY_MS }),
  ];
  const picked = stalled(
    runs,
    checkIns({
      inProgress: [
        watched("NM-1", { threads: [attached("thr_a", NOW - 2 * DAY_MS)] }),
        watched("NM-2", { threads: [attached("thr_b", NOW - 4 * DAY_MS)], runRootId: "thr_r4" }),
        watched("NM-3", { threads: [attached("thr_c", NOW - 4 * DAY_MS, { live: true })] }),
      ],
    }),
    NOW,
  );
  assert.deepEqual(picked.tasks.map((task) => task.key), ["NM-2", "NM-1"]);
  assert.deepEqual(picked.runs.map((entry) => entry.rootId), ["thr_r2", "thr_r1"]);
});

// ---------- Needs you ----------

test("Needs you: decisions by due date, none last, then oldest; runs waiting on you, longest first", () => {
  const decision = (key, dueDate, createdAt) => ({ key, title: key, labels: ["decision"], dueDate, createdAt, runRootId: null });
  const runs = [
    run("thr_w1", { status: "waiting", since: NOW - HOUR }),
    run("thr_w2", { status: "waiting", since: NOW - 3 * HOUR }),
    run("thr_b1", { status: "blocked" }),
    run("thr_c1", { status: "complete" }),
  ];
  const picked = needsYou(runs, checkIns({ decisions: [decision("NM-4", null, 1), decision("NM-3", "2026-12-11", 5), decision("NM-2", "2026-12-07", 9), decision("NM-1", "2026-12-11", 2)] }));
  assert.deepEqual(picked.decisions.map((entry) => entry.key), ["NM-2", "NM-1", "NM-3", "NM-4"]);
  assert.deepEqual(picked.runs.map((entry) => entry.rootId), ["thr_w2", "thr_w1"]);
});

test("a due date reads against today: due today, tomorrow, a date, or overdue since", () => {
  const today = Date.parse("2026-12-07T15:00:00");
  assert.deepEqual(dueLabel("2026-12-07", today), { text: "Due today", overdue: false, today: true });
  assert.deepEqual(dueLabel("2026-12-08", today), { text: "Due tomorrow", overdue: false, today: false });
  assert.equal(dueLabel("2026-12-11", today).text.startsWith("Due "), true);
  assert.equal(dueLabel("2026-12-05", today).overdue, true);
  assert.equal(dueLabel(null, today), null);
});

// ---------- Last 24 hours ----------

test("Last 24 hours: runs that started, failed or ended in the last day; exactly 24 hours ago is out", () => {
  const runs = [
    run("thr_new", { status: "running", startedAt: NOW - HOUR, lastActiveAt: NOW }),
    run("thr_edge", { status: "running", startedAt: NOW - DAY_MS, lastActiveAt: NOW }),
    run("thr_inside", { status: "running", startedAt: NOW - DAY_MS + 1, lastActiveAt: NOW }),
    run("thr_failed", { status: "failed", outcome: "failed", since: NOW - 2 * HOUR, failedAt: NOW - 2 * HOUR, endedAt: null }),
    run("thr_oldfail", { status: "failed", outcome: "failed", since: NOW - 2 * DAY_MS, failedAt: NOW - 2 * DAY_MS, endedAt: null }),
    run("thr_merged", { status: "complete", outcome: "merged", startedAt: NOW - 20 * HOUR, lastActiveAt: NOW - 3 * HOUR, endedAt: null, pr: { number: 7, state: "merged", updatedAt: NOW - 3 * HOUR } }),
    run("thr_old", { status: "complete", outcome: "ended", lastActiveAt: NOW - 2 * DAY_MS }),
  ];
  const picked = lastDay(runs, checkIns({}), NOW);
  assert.deepEqual(picked.runs.map((entry) => entry.run.rootId), ["thr_new", "thr_failed", "thr_merged", "thr_inside"]);
  assert.deepEqual(picked.runs.find((entry) => entry.run.rootId === "thr_merged").moves.map((move) => move.kind), ["started", "merged"]);
});

test("Last 24 hours: a run that failed this morning and is running again still shows the failure", () => {
  const retried = run("thr_retry", { status: "running", outcome: null, startedAt: NOW - 3 * DAY_MS, failedAt: NOW - 6 * HOUR, endedAt: null, lastActiveAt: NOW });
  assert.deepEqual(runMoves(retried, NOW), [{ kind: "failed", at: NOW - 6 * HOUR, exact: true }]);
  assert.deepEqual(lastDay([retried], checkIns({}), NOW).runs.map((entry) => entry.run.rootId), ["thr_retry"]);
});

test("Last 24 hours: a merge or close goes by its pull request's update time, never the last turn, and says its time is not reported", () => {
  const merged = (prUpdatedAt, lastActiveAt) =>
    run("thr_m", { status: "complete", outcome: "merged", lastActiveAt, endedAt: null, pr: { number: 7, state: "merged", updatedAt: prUpdatedAt } });
  assert.deepEqual(runMoves(merged(NOW - HOUR, NOW - 3 * DAY_MS), NOW), [{ kind: "merged", at: NOW - HOUR, exact: false }]);
  assert.deepEqual(runMoves(merged(NOW - 2 * DAY_MS, NOW - HOUR), NOW), [], "the last turn was today, but the PR has not changed in two days");
  assert.deepEqual(runMoves(merged(null, NOW - HOUR), NOW), [], "no update time: no guess");
  const closed = run("thr_c", { status: "complete", outcome: "closed", endedAt: null, pr: { number: 8, state: "closed", updatedAt: NOW - 2 * HOUR } });
  assert.deepEqual(runMoves(closed, NOW), [{ kind: "closed", at: NOW - 2 * HOUR, exact: false }]);
  const ended = run("thr_e", { status: "complete", outcome: "ended", endedAt: NOW - 5 * HOUR });
  assert.deepEqual(runMoves(ended, NOW), [{ kind: "ended", at: NOW - 5 * HOUR, exact: true }]);
});

test("a run summary keeps the root's failure time after the run starts again", () => {
  resetSeq();
  const root = thread("thr_root", { title: "NM-9: Retry it", status: "active", createdAt: NOW - 8 * HOUR });
  const events = [raw.request(NOW - 8 * HOUR), raw.started(NOW - 8 * HOUR), raw.completed(NOW - 6 * HOUR, "failed"), raw.request(NOW - HOUR), raw.started(NOW - HOUR)];
  const index = buildIndex(snapshot({ threads: [root], activities: new Map([["thr_root", activityOf("thr_root", events, false)]]) }));
  const [summary] = listRuns(index);
  assert.equal(summary.status, "running");
  assert.equal(summary.failedAt, NOW - 6 * HOUR);
  assert.equal(summary.endedAt, null);
});

test("Last 24 hours: task status changes in the last day, newest first, with the same edge", () => {
  const move = (key, at) => ({ key, title: key, to: "In review", by: "Merge desk", dispatchedTo: null, at, changes: 1, runRootId: null });
  const picked = lastDay([], checkIns({ statusMoves: [move("NM-1", NOW - DAY_MS), move("NM-2", NOW - 2 * HOUR), move("NM-3", NOW - DAY_MS + 1)] }), NOW);
  assert.deepEqual(picked.tasks.map((entry) => entry.key), ["NM-2", "NM-3"]);
});

test("each filter's count is the rows it shows", () => {
  const runs = [run("thr_w", { status: "waiting", since: NOW - HOUR, startedAt: NOW - 2 * HOUR }), run("thr_s", { status: "running", lastEventAt: NOW - 2 * DAY_MS })];
  const { counts } = selectCheckIns(runs, checkIns({ decisions: [{ key: "NM-1", title: "x", labels: ["approval"], dueDate: null, createdAt: 0, runRootId: null }] }), NOW);
  assert.deepEqual(counts, { all: 2, "needs-you": 2, stalled: 1, "last-24-hours": 1 });
});

// ---------- search, Started by and Machine ----------

const filter = (query, inScopeIds = null) => ({ query, inScope: (entry) => inScopeIds === null || inScopeIds.includes(entry.rootId), scoped: inScopeIds !== null });

test("a search narrows every check-in to the runs and tasks it matches, and the counts with them", () => {
  const runs = [run("thr_w", { title: "Supplier import", status: "waiting", since: NOW - HOUR }), run("thr_x", { title: "Login copy", taskKey: "NM-77", status: "waiting", since: NOW - HOUR })];
  const facts = checkIns({ decisions: [{ key: "NM-1", title: "Publish the supplier page?", labels: ["decision"], dueDate: null, createdAt: 0, runRootId: null }] });
  const found = selectCheckIns(runs, facts, NOW, filter(" supplier "));
  assert.deepEqual([found["needs-you"].decisions.map((entry) => entry.key), found["needs-you"].runs.map((entry) => entry.rootId)], [["NM-1"], ["thr_w"]]);
  assert.deepEqual(found.counts, { all: 1, "needs-you": 2, stalled: 0, "last-24-hours": 0 }, "the chips count what the filter leaves");
  assert.deepEqual(selectCheckIns(runs, facts, NOW, filter("nm-77"))["needs-you"].runs.map((entry) => entry.rootId), ["thr_x"]);
});

test("Started by and Machine reach a task row through its linked run; a task with no run shows only with both on All", () => {
  const runs = [run("thr_mine", { status: "waiting", since: NOW - HOUR }), run("thr_theirs", { status: "waiting", since: NOW - HOUR })];
  const decision = (key, runRootId) => ({ key, title: key, labels: ["decision"], dueDate: null, createdAt: 0, runRootId });
  const facts = checkIns({
    decisions: [decision("NM-1", "thr_mine"), decision("NM-2", "thr_theirs"), decision("NM-3", null)],
    inProgress: [watched("NM-4", { runRootId: "thr_theirs" }), watched("NM-5")],
    statusMoves: [{ key: "NM-6", title: "x", to: "Done", by: "Peter", dispatchedTo: null, at: NOW - HOUR, changes: 1, runRootId: "thr_mine" }, { key: "NM-7", title: "y", to: "Done", by: "Peter", dispatchedTo: null, at: NOW - HOUR, changes: 1, runRootId: null }],
  });
  const scoped = selectCheckIns(runs, facts, NOW, filter("", ["thr_mine"]));
  assert.deepEqual(scoped["needs-you"].decisions.map((entry) => entry.key), ["NM-1"]);
  assert.deepEqual(scoped.stalled.tasks.map((entry) => entry.key), []);
  assert.deepEqual(scoped["last-24-hours"].tasks.map((entry) => entry.key), ["NM-6"]);
  assert.deepEqual(scoped.counts, { all: 1, "needs-you": 2, stalled: 0, "last-24-hours": 1 });
  const all = selectCheckIns(runs, facts, NOW, filter(""));
  assert.deepEqual(all["needs-you"].decisions.map((entry) => entry.key).sort(), ["NM-1", "NM-2", "NM-3"]);
  assert.deepEqual(all.stalled.tasks.map((entry) => entry.key).sort(), ["NM-4", "NM-5"]);
});

test("Stalled searches before it drops a run a stalled task links to, so a matching run stays when its task does not match", () => {
  const runs = [run("thr_r", { title: "Rebuild the lease cache", status: "running", lastEventAt: NOW - 2 * DAY_MS })];
  const facts = checkIns({ inProgress: [watched("NM-1", { title: "Supplier onboarding", runRootId: "thr_r" })] });
  const unsearched = stalled(runs, facts, NOW, filter(""));
  assert.deepEqual([unsearched.tasks.map((task) => task.key), unsearched.runs.map((entry) => entry.rootId)], [["NM-1"], []], "listed once, through its task");
  const searched = stalled(runs, facts, NOW, filter("lease"));
  assert.deepEqual([searched.tasks.map((task) => task.key), searched.runs.map((entry) => entry.rootId)], [[], ["thr_r"]]);
  assert.equal(selectCheckIns(runs, facts, NOW, filter("lease")).counts.stalled, 1);
});

// ---------- what BB Tasks and Automations write ----------

test("the asker is the last Asker: line, so a handoff's new asker wins", () => {
  assert.equal(askerIn("Should we ship?\n\nAsker: thr_first01\n\nHanded off.\nAsker: thr_second2"), "thr_second2");
  assert.equal(askerIn("**Asker:** thr_bold001\n- Asker: `thr_listed1`"), "thr_listed1");
  assert.equal(askerIn("Asker: thr_only001"), "thr_only001");
  assert.equal(askerIn("The Asker: thr_inline1 line is prose"), null, "not at the start of a line");
  assert.equal(askerIn("Asker: Peter"), null, "names no thread");
  assert.equal(askerIn(""), null);
});

test("a status change parses in both formats BB Tasks writes", () => {
  assert.deepEqual(statusChangeIn("Status changed to In Review by Merge desk"), { to: "In Review", by: "Merge desk", dispatchedTo: null });
  assert.deepEqual(statusChangeIn("Status changed to In Progress \u00b7 dispatched to Builder"), { to: "In Progress", by: null, dispatchedTo: "Builder" });
  assert.deepEqual(statusChangeIn("  Status changed to Done by Peter Kim\n"), { to: "Done", by: "Peter Kim", dispatchedTo: null });
  assert.equal(statusChangeIn("Dispatched to Builder"), null);
  assert.equal(statusChangeIn("Priority changed to High by Peter Kim"), null);
});

// ---------- the service's join to the index ----------

function snapshot(overrides) {
  return {
    now: NOW,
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
const activityOf = (id, events, settled = true) => deriveActivity(id, events.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean), settled);

test("the service joins a task's threads to the index: live, idle or archived, and when each last moved", () => {
  resetSeq();
  const idle = thread("thr_idle", { createdAt: NOW - 5 * DAY_MS });
  const archived = thread("thr_arch", { createdAt: NOW - 5 * DAY_MS, archivedAt: NOW - DAY_MS });
  const asking = thread("thr_ask", { createdAt: NOW - 5 * DAY_MS, hasPendingInteraction: true });
  const working = thread("thr_work", { createdAt: NOW - 5 * DAY_MS, status: "active" });
  const quiet = thread("thr_quiet", { createdAt: NOW - 5 * DAY_MS, status: "active" });
  const activities = new Map([
    ["thr_idle", activityOf("thr_idle", [raw.request(NOW - 3 * DAY_MS), raw.started(NOW - 3 * DAY_MS), raw.completed(NOW - 2 * DAY_MS)])],
    ["thr_arch", activityOf("thr_arch", [raw.request(NOW - 4 * DAY_MS), raw.started(NOW - 4 * DAY_MS), raw.completed(NOW - 4 * DAY_MS + HOUR)])],
    ["thr_work", activityOf("thr_work", [raw.request(NOW - 3 * DAY_MS), raw.started(NOW - 3 * DAY_MS)], false)],
    ["thr_quiet", activityOf("thr_quiet", [raw.request(NOW - 3 * DAY_MS), raw.started(NOW - 3 * DAY_MS)], false)],
  ]);
  // The service read thr_quiet's newest event: a day and a half ago. thr_work's was not read, so it counts as moving now.
  const index = buildIndex(snapshot({ threads: [idle, archived, asking, working, quiet], activities, latestEvents: new Map([["thr_quiet", NOW - 1.5 * DAY_MS]]) }));
  const runs = listRuns(index);
  const lead = (threadId) => ({ threadId, title: threadId, liveStatus: "idle", updatedAt: NOW - 9 * DAY_MS });
  const joined = buildCheckIns(index, runs, {
    decisions: [],
    statusMoves: [],
    gates: [],
    missingThreads: new Map([["thr_gone", { live: false, archived: true, deleted: false, movedAt: 0, projectId: null }]]),
    inProgress: [{ key: "NM-1", title: "One", updatedAt: NOW - 9 * DAY_MS, threads: ["thr_idle", "thr_arch", "thr_ask", "thr_work", "thr_quiet", "thr_gone"].map(lead) }],
  });
  const threads = new Map(joined.inProgress[0].threads.map((entry) => [entry.threadId, entry]));
  assert.deepEqual(threads.get("thr_idle"), { threadId: "thr_idle", title: "thr_idle", live: false, archived: false, movedAt: NOW - 2 * DAY_MS });
  assert.deepEqual([threads.get("thr_arch").archived, threads.get("thr_arch").live, threads.get("thr_arch").movedAt], [true, false, NOW - 4 * DAY_MS + HOUR]);
  assert.equal(threads.get("thr_ask").live, true, "waiting on a question");
  assert.deepEqual([threads.get("thr_work").live, threads.get("thr_work").movedAt], [true, NOW]);
  assert.deepEqual([threads.get("thr_quiet").live, threads.get("thr_quiet").movedAt], [true, NOW - 1.5 * DAY_MS]);
  assert.deepEqual(threads.get("thr_gone"), { threadId: "thr_gone", title: "thr_gone", live: false, archived: true, movedAt: NOW - 9 * DAY_MS }, "direct lookup confirmed the archive");
  assert.equal(joined.gatesKnown, true);
  assert.equal(buildCheckIns(index, runs, { decisions: [], statusMoves: [], gates: null, inProgress: [] }).gatesKnown, false, "gates unread");
});

test("a decision names its asker's run, else its parent's run, else its own key's run", () => {
  const root = thread("thr_root", { title: "NM-10: Build it" });
  const child = thread("thr_child", { parentId: "thr_root", title: "Review it" });
  const other = thread("thr_other", { title: "NM-20: Another" });
  const index = buildIndex(snapshot({ threads: [root, child, other] }));
  const runs = listRuns(index);
  const decision = (key, asker, parentKey) => ({ key, title: key, labels: ["decision"], dueDate: null, createdAt: 0, parentKey, asker });
  const joined = buildCheckIns(index, runs, {
    decisions: [decision("NM-30", "thr_child", null), decision("NM-31", null, "NM-20"), decision("NM-20", null, null), decision("NM-32", "thr_missing", null)],
    statusMoves: [],
    gates: [],
    inProgress: [],
  });
  assert.deepEqual(
    joined.decisions.map((entry) => [entry.key, entry.runRootId]),
    [
      ["NM-30", "thr_root"],
      ["NM-31", "thr_other"],
      ["NM-20", "thr_other"],
      ["NM-32", null],
    ],
  );
});

// ---------- the control ----------

test("the check-in bar shows each filter with its count, marks the one on, and tints Needs you while it holds something", () => {
  const counts = { all: 12, "needs-you": 3, stalled: 0, "last-24-hours": 5 };
  const html = renderToStaticMarkup(createElement(CheckInBar, { value: "stalled", counts, onChange: () => {} }));
  assert.match(html, /role="group" aria-label="Check-ins"/);
  for (const [label, count] of [["All", 12], ["Needs you", 3], ["Stalled", 0], ["Last 24 hours", 5]]) assert.match(html, new RegExp(`>${label}<span[^>]*>${count}</span></button>`));
  assert.match(html, /aria-pressed="true"[^>]*data-check-in="stalled"/);
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
  assert.match(html, /data-check-in="needs-you" class="[^"]*border-amber-500/);
  const calm = renderToStaticMarkup(createElement(CheckInBar, { value: "all", counts: { ...counts, "needs-you": 0 }, onChange: () => {} }));
  assert.doesNotMatch(calm, /border-amber-500/);
});

test("clicking a filter switches to it; clicking the one already on does nothing", () => {
  const picked = [];
  const bar = CheckInBar({ value: "all", counts: { all: 1, "needs-you": 0, stalled: 0, "last-24-hours": 0 }, onChange: (next) => picked.push(next) });
  const buttons = new Map(bar.props.children.map((button) => [button.props["data-check-in"], button]));
  buttons.get("needs-you").props.onClick();
  buttons.get("last-24-hours").props.onClick();
  buttons.get("all").props.onClick();
  assert.deepEqual(picked, ["needs-you", "last-24-hours"]);
});

test("each filter has its own path, so Needs you can be bookmarked; All stays the plain Runs path", () => {
  for (const view of ["needs-you", "stalled", "last-24-hours"]) {
    assert.equal(routePath({ page: "runs", view }), `runs/${view}`);
    assert.deepEqual(parseRoute(`runs/${view}`), { page: "runs", view });
  }
  assert.equal(routePath({ page: "runs", view: "all" }), "");
  assert.deepEqual(parseRoute(""), { page: "runs", view: "all" });
  assert.deepEqual(parseRoute("runs/not-a-filter"), { page: "runs", view: "all" });
  assert.deepEqual(parseRoute("runs/thr_abc123"), { page: "run", rootId: "thr_abc123", threadId: null });
});

test("PR events survive a failed root and a different open PR in the same run", () => {
  const root = thread("thr_root", { status: "error" });
  const children = ["merged", "closed"].map((id) => thread(id, { parentId: root.id }));
  const prs = new Map([root, ...children].map((t, i) => [t.environmentId, {
    number: 1, url: `https://github.com/org/repo${i}/pull/1`, state: ["open", "merged", "closed"][i], updatedAt: NOW - HOUR,
  }]));
  const activities = new Map([[root.id, activityOf(root.id, [raw.started(NOW - 48 * HOUR), raw.completed(NOW - 47 * HOUR, "failed")])]]);
  const [summary] = listRuns(buildIndex(snapshot({ threads: [root, ...children], activities, prs })));
  assert.equal(summary.status, "failed");
  assert.deepEqual(runMoves(summary, NOW).map(({ kind, at, exact }) => [kind, at, exact]).sort(), [
    ["closed", NOW - HOUR, false], ["merged", NOW - HOUR, false],
  ]);
});

test("a blocked run's latest request resets its quiet clock while the first request dates its start", () => {
  const root = thread("thr_root", { title: "NM-123: retry" });
  const events = [raw.request(NOW - 48 * HOUR), raw.started(NOW - 48 * HOUR), raw.completed(NOW - 47 * HOUR), raw.request(NOW - HOUR)];
  const activities = new Map([[root.id, activityOf(root.id, events)]]);
  const [summary] = listRuns(buildIndex(snapshot({ threads: [root], activities, blockedKeys: new Set(["NM-123"]) })));
  assert.equal(summary.startedAt, NOW - 48 * HOUR);
  assert.equal(isStalledRun(summary, NOW), false);
  assert.equal(summary.lastEventAt, NOW - HOUR);
});

test("a metadata update on an errored thread cannot date a failed turn", () => {
  const root = thread("thr_root", { status: "error", updatedAt: NOW - HOUR });
  const [summary] = listRuns(buildIndex(snapshot({ threads: [root] })));
  assert.deepEqual([summary.since, summary.failedAt, runMoves(summary, NOW)], [null, null, []]);
});

test("a new idle thread with no turn has a start but no known end", () => {
  const [summary] = listRuns(buildIndex(snapshot({ threads: [thread("thr_root", { createdAt: NOW - HOUR })] })));
  assert.deepEqual(runMoves(summary, NOW).map((move) => move.kind), ["started"]);
});

test("a known wait sorts ahead of an undated wait on an older run", () => {
  const runs = [run("old", { status: "waiting" }), run("asked", { status: "waiting", since: NOW - HOUR })];
  assert.deepEqual(needsYou(runs, checkIns({})).runs.map((row) => row.rootId), ["asked", "old"]);
});

test("recent activity on the task-thread attachment counts even for an indexed idle thread", () => {
  const root = thread("thr_old");
  const index = buildIndex(snapshot({ threads: [root] }));
  const attached = { threadId: root.id, title: root.title, updatedAt: NOW - HOUR, liveStatus: "completed" };
  const joined = buildCheckIns(index, [], { ...checkIns({}), gates: [], inProgress: [watched("NM-1", { threads: [attached] })] });
  assert.equal(isStalledTask(joined.inProgress[0], NOW), false);
});

test("status change counts age out while the latest change is still in the window", () => {
  const latest = NOW - HOUR;
  const facts = checkIns({ statusMoves: [{ key: "NM-1", title: "Task", at: latest, changes: 2, changeTimes: [NOW - DAY_MS, latest] }] });
  assert.equal(lastDay([], facts, NOW).tasks[0].changes, 1);
});

test("a later indexed request restarts the open PR abandonment clock", () => {
  const root = thread("thr_root");
  const events = [raw.started(T0), raw.completed(T0 + HOUR), raw.request(NOW - HOUR)];
  const prs = new Map([[root.environmentId, { number: 1, url: "https://example.org/pull/1", state: "open" }]]);
  const [summary] = listRuns(buildIndex(snapshot({ threads: [root], activities: new Map([[root.id, activityOf(root.id, events)]]), prs })));
  assert.notEqual(summary.outcome, "abandoned");
});
