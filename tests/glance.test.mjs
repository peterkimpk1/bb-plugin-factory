// A run readable at a glance (FV-21): Blocked and Failed say why and since
// when, a coordinator is not a run, and a status line leads with what needs
// you.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN, T0, raw, resetSeq, thread } from "./fixtures.mjs";

const { latestBlockedNote } = await import("../src/blocked.ts");
const { deriveActivity, slimEvent } = await import("../src/events.ts");
const { buildIndex, listRuns, prRuns, summarize } = await import("../src/view.ts");
const { coordinatorLine, seatLine, slimLine, starterName, statusLine } = await import("../src/ui/glance.ts");
const { buildFeed, feedCounts, filterFeed, runSource } = await import("../src/ui/feed.ts");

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
  const rows = buildFeed(runs, null);
  assert.ok(rows.some((row) => row.key === "coordinator:thr_queue"), "the live queue is a row of its own");
  assert.ok(!rows.some((row) => row.key === "run:thr_queue"), "the coordinator is not a run in the list");
  assert.equal(feedCounts(rows).get("running"), 2, "the lone run and the working item, not the coordinator");
});

test("the status line of a run that needs you says so first", () => {
  resetSeq();
  const root = thread("thr_root", { title: "Fix ingest" });
  const child = thread("thr_child", { parentId: "thr_root", title: "Build the fix", hasPendingInteraction: true, status: "active" });
  const question = raw.question(T0 + HOUR, "int_1", "pending");
  const activity = deriveActivity("thr_child", [slimEvent(question, { hasParent: true })].filter(Boolean), false);
  const run = summarize(buildIndex(snapshot({ threads: [root, child], activities: new Map([["thr_child", activity]]) })), "thr_root");
  assert.equal(run.status, "waiting");
  assert.equal(statusLine(run, T0 + HOUR + 12 * MIN), "A question in Build the fix · for 12m");

  // A coordinator's line: who needs you, then what works, then failures, then the count.
  const items = [{ status: "waiting" }, { status: "waiting" }, { status: "running" }, ...Array(8).fill({ status: "failed" }), { status: "blocked" }, { status: "complete" }];
  assert.equal(coordinatorLine(items, 81), "2 need you · 1 working · 8 failed · 1 blocked · 81 work items");
  assert.equal(coordinatorLine([{ status: "failed" }, { status: "complete" }], 5), "Nothing working · 1 failed · 5 work items");
});

test("a run names its seats, its outcome and its review rounds", () => {
  resetSeq();
  const pr = (state) => ({ number: 41, url: "https://github.com/o/r/pull/41", title: "Fix ingest", state, inMergeQueue: false });
  const turns = (model, reasoning) => [raw.request(T0, { execution: { model, reasoningLevel: reasoning } }), raw.started(T0), raw.completed(T0 + 10 * MIN)];
  const lead = thread("thr_root", { title: "Fix ingest (NM-41)" });
  const build = thread("thr_build", { parentId: "thr_root", title: "Build the fix" });
  const review = thread("thr_review", { parentId: "thr_root", title: "Review PR #41" });
  const again = thread("thr_review2", { parentId: "thr_root", title: "Review PR #41 again" });
  const idle = thread("thr_idle", { parentId: "thr_root", title: "Never started" });
  const activities = new Map([
    ["thr_root", turns("claude-opus-5-5", "xhigh")],
    ["thr_build", turns("claude-opus-5-5", "xhigh")],
    ["thr_review", turns("gpt-5.6", "high")],
    ["thr_review2", turns("claude-opus-5-5", "xhigh")],
  ].map(([id, events]) => [id, deriveActivity(id, events.map((event) => slimEvent(event, { hasParent: id !== "thr_root" })).filter(Boolean), id === "thr_root")]));
  const threads = [lead, build, review, again, idle];
  const run = (state, now = T0 + 10 * HOUR) => {
    const prs = new Map([["env_thr_root", pr(state)]]);
    return summarize(buildIndex(snapshot({ now, threads, activities, prs })), "thr_root");
  };

  const merged = run("merged");
  assert.equal(merged.outcome, "merged");
  assert.equal(merged.reviewRounds, 2, "two agents worked in Review");
  assert.deepEqual(merged.seats, [
    { model: "claude-opus-5-5", reasoning: "xhigh", agents: 3 },
    { model: "gpt-5.6", reasoning: "high", agents: 1 },
  ], "the agent with no turn has no seat");
  assert.equal(merged.statusReason, "PR #41 merged after 2 review rounds");
  assert.equal(seatLine(merged), "5 agents · Opus 5.5 xhigh ×3, GPT-5.6 high");

  assert.equal(run("closed").outcome, "closed");
  const open = run("open");
  assert.equal(open.outcome, "ended", "stopped with its pull request open, but not for a week");
  assert.equal(open.statusReason, "PR #41 open, nothing working");
  const left = run("open", T0 + 8 * DAY);
  assert.equal(left.outcome, "abandoned");
  assert.equal(statusLine(left, T0 + 8 * DAY), "PR #41 left open · idle 7d 23h");

  const working = summarize(buildIndex(snapshot({ threads: [lead, { ...build, status: "active" }], activities, prs: new Map([["env_thr_root", pr("open")]]) })), "thr_root");
  assert.equal(working.outcome, null, "a run in flight has no outcome yet");
});

test("Mine is the work you started: a work item is yours when you started its coordinator", () => {
  const run = (rootId, starter, partOf = null) => ({ rootId, title: rootId, taskKey: null, starter: { kind: starter === "You" ? "outside" : "automation", label: starter }, partOf, workItems: null, requestedBy: null, startedAt: 0, lastEventAt: 0 });
  const runs = [
    { ...run("thr_queue", "You"), workItems: 2, live: true },
    run("thr_item", "Merge queue", { rootId: "thr_queue", title: "Merge queue" }),
    run("thr_nightly", "Nightly sweep"),
    run("thr_mine", "You"),
  ];
  const mine = filterFeed(buildFeed(runs, null), { who: "mine", status: null, query: "", range: null }).map((row) => row.key);
  assert.deepEqual(mine.sort(), ["coordinator:thr_queue", "run:thr_item", "run:thr_mine"]);
});

// NM-3477: a run row is its status, its title and one line: state, time and who started it.
test("the slim row's line says the state, how long and who started it, and nothing else", () => {
  const base = { status: "running", statusReason: "Now in Build", since: null, startedAt: T0, starter: { kind: "outside", label: "Outside intake" }, requestedBy: null, outcome: null, pr: null };
  const now = T0 + 40 * MIN;
  assert.equal(slimLine(base, now), "Running, started 40 min ago · by outside intake");
  assert.equal(slimLine({ ...base, status: "waiting", statusReason: "A question in Build", since: T0 + 28 * MIN }, now), "Waiting on you for 12m · by outside intake");
  assert.equal(slimLine({ ...base, status: "blocked", since: now - 2 * DAY - 4 * HOUR, starter: { kind: "desk", label: "Docs desk" } }, now), "Blocked for 2d 4h · by Docs desk");
  assert.equal(slimLine({ ...base, status: "failed", since: now - 2 * HOUR, starter: { kind: "automation", label: "Automation" } }, now), "Failed 2 h ago · by Automation");
  assert.equal(slimLine({ ...base, status: "complete", outcome: "merged", since: null, endedAt: now - HOUR, pr: { number: 9, updatedAt: now - HOUR } }, now), "Merged 1 h ago · by outside intake");
  assert.equal(slimLine({ ...base, status: "complete", outcome: "ended", since: null, endedAt: T0 }, now), "Complete 40 min ago · by outside intake");
  assert.equal(slimLine({ ...base, starter: { kind: "unknown", label: "Unknown" }, requestedBy: { name: "Avery Lane", githubLogin: "avery-lane", via: "discord" } }, now), "Running, started 40 min ago · by Avery Lane from Discord");
  assert.ok(!slimLine({ ...base, status: "failed", since: now - HOUR, statusReason: "Typecheck failed" }, now).includes("Typecheck"), "the reason is in the tooltip and the detail, not the line");
});

test("a merge or close goes by GitHub's merge time, never the run's last BB event", () => {
  const now = T0 + 3 * DAY;
  const base = { status: "complete", statusReason: null, since: null, startedAt: T0, starter: { kind: "outside", label: "Outside intake" }, requestedBy: null, lastEventAt: now - 2 * DAY };
  assert.equal(slimLine({ ...base, outcome: "merged", endedAt: now - HOUR, pr: { number: 9, updatedAt: now - HOUR } }, now), "Merged 1 h ago · by outside intake");
  assert.equal(slimLine({ ...base, outcome: "closed", endedAt: now - 2 * HOUR, pr: { number: 9, updatedAt: now - HOUR } }, now), "Closed 2 h ago · by outside intake");
  // GitHub not read yet: the pull request's update time, said as that; never the last BB event.
  assert.equal(slimLine({ ...base, outcome: "merged", endedAt: null, pr: { number: 9, updatedAt: now - 3 * HOUR } }, now), "Merged · PR updated 3 h ago · by outside intake");
  assert.equal(slimLine({ ...base, outcome: "merged", endedAt: null, pr: { number: 9, updatedAt: null } }, now), "Merged · by outside intake");
});

test("the summary's end of a merged run is the merge time Factory's GitHub read gives", () => {
  resetSeq();
  const root = thread("thr_root", { title: "Fix ingest (NM-41)" });
  const url = "https://github.com/o/r/pull/41";
  const prs = new Map([["env_thr_root", { number: 41, url, title: "Fix ingest", state: "merged", inMergeQueue: false, updatedAt: T0 + 9 * HOUR }]]);
  const merged = summarize(buildIndex(snapshot({ threads: [root], prs, prEndings: new Map([[url, T0 + 8 * HOUR]]) })), "thr_root");
  assert.equal(merged.outcome, "merged");
  assert.equal(merged.endedAt, T0 + 8 * HOUR);
  assert.equal(summarize(buildIndex(snapshot({ threads: [root], prs })), "thr_root").endedAt, null);
});

test("every pull request any thread of a local run made maps to that run", () => {
  const root = thread("thr_root", { title: "Fix ingest (NM-41)" });
  const child = thread("thr_child", { parentId: "thr_root", title: "Build the fix" });
  const pr = (number, state) => ({ number, url: `https://github.com/o/r/pull/${number}`, title: `PR ${number}`, state, inMergeQueue: false, updatedAt: T0 + number });
  const index = buildIndex(snapshot({ threads: [root, child], prs: new Map([["env_thr_root", pr(41, "open")], ["env_thr_child", pr(42, "open")]]) }));
  assert.deepEqual([...prRuns(index)].sort(), [["https://github.com/o/r/pull/41", "thr_root"], ["https://github.com/o/r/pull/42", "thr_root"]]);
});

test("while the Discord plugin cannot say who asked, a run it started has an unknown requester, never its ordinary starter", () => {
  const discordRun = thread("thr_disc", { title: "Add CSV export", originPluginId: "discord-notifications" });
  const mine = thread("thr_mine", { title: "Mine" });
  const index = buildIndex(snapshot({ threads: [discordRun, mine], requesters: new Map(), requestersKnown: false }));
  const unknown = summarize(index, "thr_disc");
  assert.deepEqual(unknown.requestedBy, { name: null, githubLogin: null, via: "discord" });
  assert.equal(summarize(index, "thr_mine").requestedBy, null);
  assert.equal(starterName(unknown), "a Discord user");
  assert.equal(runSource(unknown), "Discord · a Discord user");
  assert.equal(slimLine({ ...unknown, status: "running" }, unknown.startedAt + 5 * MIN), "Running, started 5 min ago · by a Discord user");
});

test("a run started from Discord names the requester as its source", () => {
  const run = { rootId: "r", partOf: null, starter: { kind: "unknown", label: "Unknown" }, requestedBy: { name: "Avery Lane", githubLogin: "avery-lane", via: "discord" } };
  assert.equal(runSource(run), "Discord · Avery Lane");
  assert.equal(starterName({ ...run, requestedBy: null, starter: { kind: "outside", label: "Outside intake" } }), "outside intake");
});

test("Factory names the person for a start through the Discord plugin's command, and Outside intake for one with no gate record (NM-3933)", () => {
  const typedInBb = (id) => deriveActivity(id, [raw.request(T0, { initiator: "user", source: "spawn" })].map((event) => slimEvent(event, { hasParent: false })).filter(Boolean), true);
  const command = thread("thr_cmd", { title: "Tidy the fixtures", originPluginId: "discord-notifications" });
  const outside = thread("thr_mcp", { title: "Started over MCP" });
  const index = buildIndex(snapshot({
    threads: [command, outside],
    activities: new Map([["thr_cmd", typedInBb("thr_cmd")], ["thr_mcp", typedInBb("thr_mcp")]]),
    requesters: new Map([["thr_cmd", { name: "Avery Lane", githubLogin: null }]]),
    requestersKnown: true,
  }));
  const cmd = summarize(index, "thr_cmd");
  assert.deepEqual(cmd.starter, { kind: "person", label: "Avery Lane" });
  assert.equal(starterName(cmd), "Avery Lane from Discord");
  const mcp = summarize(index, "thr_mcp");
  assert.deepEqual(mcp.starter, { kind: "outside", label: "Outside intake" });
  assert.equal(mcp.requestedBy, null);
  assert.equal(starterName(mcp), "outside intake");
  // Still the owner's own BB: the Mine filter keeps it.
  assert.deepEqual(buildFeed([cmd, mcp], null).filter((row) => row.mine).map((row) => row.title), ["Started over MCP"]);
});

test("the run summary carries the root thread's branch and its Discord requester", () => {
  const root = thread("thr_root", { title: "Add CSV export (NM-3477)", branch: "feat/NM-3477-csv" });
  const index = buildIndex(snapshot({ threads: [root], requesters: new Map([["thr_root", { name: "Avery Lane", githubLogin: "avery-lane" }]]) }));
  const run = summarize(index, "thr_root");
  assert.equal(run.branch, "feat/NM-3477-csv");
  assert.deepEqual(run.requestedBy, { name: "Avery Lane", githubLogin: "avery-lane", discordId: null, via: "discord" });
  const plain = summarize(buildIndex(snapshot({ threads: [thread("thr_b")] })), "thr_b");
  assert.equal(plain.branch, null);
  assert.equal(plain.requestedBy, null);
});
