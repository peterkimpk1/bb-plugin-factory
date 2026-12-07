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

const { DAY_MS, dueLabel, isStalledRun, isStalledTask, lastDay, needsYou, searchPicks, selectCheckIns, stalled } = await import("../src/checkins.ts");
const { buildCheckIns, gateFor } = await import("../src/checkin-facts.ts");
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

test("Stalled: a task with a wake gate is not stalled; a task with no thread goes by its own last update", () => {
  const old = NOW - 2 * DAY_MS;
  assert.equal(isStalledTask(watched("NM-1", { threads: [attached("thr_a", old)], gate: "Wake thr_a: NM-1 handoff" }), NOW), false);
  assert.equal(isStalledTask(watched("NM-1", { updatedAt: NOW - DAY_MS }), NOW), true, "no thread, untouched for exactly 24 hours");
  assert.equal(isStalledTask(watched("NM-1", { updatedAt: NOW - HOUR }), NOW), false);
});

test("Stalled: a gate counts when it names the task's key or one of its threads, or re-prompts one of its threads", () => {
  const threads = new Set(["thr_abc123"]);
  const gate = (name, targetThreadId = null) => [{ name, targetThreadId }];
  assert.equal(gateFor("NM-12", threads, gate("Wake thr_zzz: task-done NM-12")), "Wake thr_zzz: task-done NM-12");
  assert.equal(gateFor("NM-12", threads, gate("Wake thr_abc123: lease free")), "Wake thr_abc123: lease free");
  assert.equal(gateFor("NM-12", threads, gate("Weekly check-in", "thr_abc123")), "Weekly check-in");
  assert.equal(gateFor("NM-12", threads, gate("Wake thr_zzz: NM-123 merged")), null, "another key that starts the same");
  assert.equal(gateFor("NM-12", threads, gate("Wake thr_zzz: XNM-12 merged")), null);
  assert.equal(gateFor("NM-12", threads, gate("Wake thr_abc1234: lease free")), null, "another thread that starts the same");
  assert.equal(gateFor("NM-12", threads, null), null, "gates unread");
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
    run("thr_failed", { status: "failed", outcome: "failed", since: NOW - 2 * HOUR }),
    run("thr_oldfail", { status: "failed", outcome: "failed", since: NOW - 2 * DAY_MS }),
    run("thr_merged", { status: "complete", outcome: "merged", startedAt: NOW - 20 * HOUR, lastActiveAt: NOW - 3 * HOUR }),
    run("thr_old", { status: "complete", outcome: "ended", lastActiveAt: NOW - 2 * DAY_MS }),
  ];
  const picked = lastDay(runs, checkIns({}), NOW);
  assert.deepEqual(picked.runs.map((entry) => entry.run.rootId), ["thr_new", "thr_failed", "thr_merged", "thr_inside"]);
  assert.deepEqual(picked.runs.find((entry) => entry.run.rootId === "thr_merged").moves.map((move) => move.kind), ["started", "merged"]);
});

test("Last 24 hours: task status changes in the last day, newest first, with the same edge", () => {
  const move = (key, at) => ({ key, title: key, to: "In review", by: "Merge desk", at, changes: 1, runRootId: null });
  const picked = lastDay([], checkIns({ statusMoves: [move("NM-1", NOW - DAY_MS), move("NM-2", NOW - 2 * HOUR), move("NM-3", NOW - DAY_MS + 1)] }), NOW);
  assert.deepEqual(picked.tasks.map((entry) => entry.key), ["NM-2", "NM-3"]);
});

test("each filter's count is the rows it shows", () => {
  const runs = [run("thr_w", { status: "waiting", since: NOW - HOUR, startedAt: NOW - 2 * HOUR }), run("thr_s", { status: "running", lastEventAt: NOW - 2 * DAY_MS })];
  const { counts } = selectCheckIns(runs, checkIns({ decisions: [{ key: "NM-1", title: "x", labels: ["approval"], dueDate: null, createdAt: 0, runRootId: null }] }), NOW);
  assert.deepEqual(counts, { all: 2, "needs-you": 2, stalled: 1, "last-24-hours": 1 });
});

test("a search narrows every check-in to the runs and tasks it matches, and their counts with them", () => {
  const runs = [run("thr_w", { title: "Supplier import", status: "waiting", since: NOW - HOUR }), run("thr_x", { title: "Login copy", taskKey: "NM-77", status: "waiting", since: NOW - HOUR })];
  const picks = selectCheckIns(runs, checkIns({ decisions: [{ key: "NM-1", title: "Publish the supplier page?", labels: ["decision"], dueDate: null, createdAt: 0, runRootId: null }] }), NOW);
  const found = searchPicks(picks, " supplier ");
  assert.deepEqual([found["needs-you"].decisions.map((entry) => entry.key), found["needs-you"].runs.map((entry) => entry.rootId)], [["NM-1"], ["thr_w"]]);
  assert.equal(found.counts["needs-you"], 2);
  assert.deepEqual(searchPicks(picks, "nm-77")["needs-you"].runs.map((entry) => entry.rootId), ["thr_x"]);
  assert.equal(searchPicks(picks, ""), picks);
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
    inProgress: [{ key: "NM-1", title: "One", updatedAt: NOW - 9 * DAY_MS, threads: ["thr_idle", "thr_arch", "thr_ask", "thr_work", "thr_quiet", "thr_gone"].map(lead) }],
  });
  const threads = new Map(joined.inProgress[0].threads.map((entry) => [entry.threadId, entry]));
  assert.deepEqual(threads.get("thr_idle"), { threadId: "thr_idle", title: "thr_idle", live: false, archived: false, movedAt: NOW - 2 * DAY_MS });
  assert.deepEqual([threads.get("thr_arch").archived, threads.get("thr_arch").live, threads.get("thr_arch").movedAt], [true, false, NOW - 4 * DAY_MS + HOUR]);
  assert.equal(threads.get("thr_ask").live, true, "waiting on a question");
  assert.deepEqual([threads.get("thr_work").live, threads.get("thr_work").movedAt], [true, NOW]);
  assert.deepEqual([threads.get("thr_quiet").live, threads.get("thr_quiet").movedAt], [true, NOW - 1.5 * DAY_MS]);
  assert.deepEqual(threads.get("thr_gone"), { threadId: "thr_gone", title: "thr_gone", live: false, archived: true, movedAt: NOW - 9 * DAY_MS }, "not indexed: archived, as of its row in Tasks");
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
