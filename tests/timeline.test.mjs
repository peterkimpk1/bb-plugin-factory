import "./resolve.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MIN, T0, raw, resetSeq, thread } from "./fixtures.mjs";

const { reasonFor, waitSignals, openSignals } = await import("../src/waits.ts");
const { idleGaps, layoutTimeline, stepAt, turnBlock, verificationBlock } = await import("../src/timeline.ts");
const { parseVerificationRows, receiptSessions } = await import("../src/verification.ts");
const { METRICS_COMMAND_EXAMPLE, dashboardSources, parseMetrics } = await import("../src/metrics.ts");
const { deriveActivity, slimEvent } = await import("../src/events.ts");
const { buildIndex, listRuns, runDetail, summarize } = await import("../src/view.ts");

const HOUR = 60 * MIN;
const signal = (reason, start, end, detail = reason) => ({ reason, start, end, detail });
const block = (id, column, start, end, overrides = {}) => ({ id, threadId: `thr_${id}`, column, kind: "turn", start, end, tone: end === null ? "running" : "done", title: "Turn", detail: "", leaseWaitMs: null, ...overrides });

// ---------- wait reasons ----------

test("a gap takes the reason of the signal covering most of it", () => {
  const signals = [signal("usage-limit", T0, T0 + 20 * MIN), signal("question", T0 + 10 * MIN, T0 + 3 * HOUR)];
  assert.equal(reasonFor(T0, T0 + 3 * HOUR, signals, T0 + 5 * HOUR).reason, "question");
});

test("a signal covering under half the gap names nothing, rather than guessing", () => {
  assert.equal(reasonFor(T0, T0 + 3 * HOUR, [signal("question", T0, T0 + HOUR)], T0 + 5 * HOUR), null);
});

test("an open signal counts up to now, and ties go to your reasons", () => {
  const now = T0 + 2 * HOUR;
  assert.equal(reasonFor(T0, now, [signal("lease", T0, null)], now).reason, "lease");
  const tie = [signal("lease", T0, T0 + HOUR), signal("decision", T0, T0 + HOUR)];
  assert.equal(reasonFor(T0, T0 + HOUR, tie, now).reason, "decision");
});

test("signals come from questions, usage limits, Trail gates, decisions, leases and the merge queue", () => {
  const activity = { turns: [], firstRequest: null, questions: [{ start: T0, end: null, prompt: "Ship?" }], usageLimits: [{ start: T0, end: T0 + MIN, detail: "429" }], model: null, reasoning: null };
  const signals = waitSignals({
    activities: [activity],
    trailSteps: [
      { title: "Approve", gate: true, startedAt: T0, endedAt: null, request: { summary: "Approve the deploy" } },
      { title: "Change", gate: false, startedAt: T0, endedAt: null, request: null },
    ],
    decisions: [{ key: "NM-1", title: "Publish?", createdAt: T0, closedAt: T0 + HOUR }],
    verification: [{ requirement: "database", startedAt: T0, leaseWaitMs: 5 * MIN }, { requirement: "build", startedAt: T0, leaseWaitMs: null }],
    inMergeQueueSince: T0,
  });
  assert.deepEqual(signals.map((entry) => entry.reason).sort(), ["decision", "gate", "lease", "merge-queue", "question", "usage-limit"]);
  assert.equal(signals.find((entry) => entry.reason === "lease").end, T0 + 5 * MIN);
  assert.deepEqual(openSignals(signals, T0 + 2 * HOUR).map((entry) => entry.reason).sort(), ["gate", "merge-queue", "question"]);
});

// ---------- idle gaps ----------

test("idle stretches of 15 minutes or more between blocks collapse into gaps with their reason", () => {
  const blocks = [block("a", "lead", T0, T0 + 10 * MIN), block("b", "build", T0 + 5 * MIN, T0 + 20 * MIN), block("c", "build", T0 + 30 * MIN, T0 + 40 * MIN), block("d", "lead", T0 + 4 * HOUR, T0 + 4 * HOUR + 5 * MIN)];
  const gaps = idleGaps(blocks, [signal("question", T0 + 40 * MIN, T0 + 4 * HOUR, "Merge #1?")], { minGapMs: 15 * MIN, now: T0 + 5 * HOUR, trailing: false });
  assert.equal(gaps.length, 1, "the 10-minute pause stays inline");
  assert.deepEqual(gaps[0], { start: T0 + 40 * MIN, end: T0 + 4 * HOUR, open: false, reason: "question", detail: "Merge #1?" });
});

test("a run still waiting gets an open trailing gap up to now", () => {
  const gaps = idleGaps([block("a", "lead", T0, T0 + 10 * MIN)], [signal("decision", T0 + 10 * MIN, null)], { minGapMs: 15 * MIN, now: T0 + 3 * HOUR, trailing: true });
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].open, true);
  assert.equal(gaps[0].reason, "decision");
  assert.equal(idleGaps([block("a", "lead", T0, T0 + 10 * MIN)], [], { minGapMs: 15 * MIN, now: T0 + 3 * HOUR, trailing: false }).length, 0);
});

test("a running block keeps the run busy up to now", () => {
  const gaps = idleGaps([block("a", "build", T0, null), block("b", "lead", T0 + 2 * HOUR, T0 + 2 * HOUR + MIN)], [], { minGapMs: 15 * MIN, now: T0 + 3 * HOUR, trailing: false });
  assert.equal(gaps.length, 0);
});

// ---------- turn and verification blocks ----------

test("a turn block takes its column from the Trail step it started in", () => {
  const turn = { threadId: "thr_a", startSeq: 4, startedAt: T0 + 30 * MIN, endedAt: T0 + 40 * MIN, outcome: "completed", requester: "you", model: "claude-opus-5-5", reasoning: "xhigh" };
  const steps = [{ title: "Understand", startedAt: T0 }, { title: "Verify", startedAt: T0 + 20 * MIN }, { title: "Ship", startedAt: null }];
  assert.equal(stepAt(steps, T0 + 30 * MIN), "Verify");
  const laid = turnBlock(turn, { depth: 0, title: "Fix ingest", taskLabels: [] }, steps);
  assert.equal(laid.column, "qualify");
  assert.equal(laid.title, "Turn from you");
  assert.equal(laid.detail, "claude-opus-5-5 · xhigh");
  assert.equal(laid.tone, "done");
});

test("a verification block always goes in Qualify and merge, failed or passed by its status", () => {
  const row = { commandId: "02-e2e", sessionId: "s1", threadId: "thr_a", worktree: "nm-1-thr_a", requirement: "browser-e2e", script: "e2e:storage", headSha: "abc", hostLabel: null, startedAt: T0, finishedAt: T0 + HOUR, status: "failed", leaseWaitMs: 15 * MIN, sessionStatus: "unsealed", superseded: false };
  const laid = verificationBlock(row, "thr_a");
  assert.equal(laid.column, "qualify");
  assert.equal(laid.tone, "failed");
  assert.equal(laid.leaseWaitMs, 15 * MIN);
  assert.equal(verificationBlock({ ...row, finishedAt: null }, "thr_a").tone, "running");
});

// ---------- layout ----------

const layoutOptions = { now: T0 + 10 * HOUR, pxPerMinute: 2, gapPx: 28, minBlockPx: 6, tickSpacingPx: 48 };

test("active time is scaled, each gap is one fixed band, and blocks after a gap sit below it", () => {
  const blocks = [block("a", "lead", T0, T0 + 30 * MIN), block("b", "lead", T0 + 5 * HOUR, T0 + 5 * HOUR + 10 * MIN)];
  const gaps = [{ start: T0 + 30 * MIN, end: T0 + 5 * HOUR, open: false, reason: null, detail: null }];
  const layout = layoutTimeline(blocks, gaps, layoutOptions);
  assert.deepEqual(layout.rows.map((row) => [row.kind, row.top, row.height]), [["active", 0, 60], ["gap", 60, 28], ["active", 88, 20]]);
  assert.deepEqual(layout.blocks.map((laid) => [laid.id, laid.top, laid.height]), [["a", 0, 60], ["b", 88, 20]]);
  assert.equal(layout.height, 108);
});

test("overlapping blocks in one column share it in lanes; other columns are unaffected", () => {
  const blocks = [block("a", "build", T0, T0 + 20 * MIN), block("b", "build", T0 + 10 * MIN, T0 + 30 * MIN), block("c", "build", T0 + 25 * MIN, T0 + 35 * MIN), block("d", "review", T0, T0 + 5 * MIN)];
  const laid = new Map(layoutTimeline(blocks, [], layoutOptions).blocks.map((entry) => [entry.id, entry]));
  assert.deepEqual([laid.get("a").lane, laid.get("b").lane, laid.get("c").lane], [0, 1, 0]);
  assert.equal(laid.get("a").lanes, 2);
  assert.equal(laid.get("d").lanes, 1);
});

test("a tiny block still gets a visible height, and ticks keep their spacing", () => {
  const layout = layoutTimeline([block("a", "lead", T0, T0 + 1000), block("b", "lead", T0, T0 + 2 * HOUR)], [], layoutOptions);
  assert.equal(layout.blocks.find((entry) => entry.id === "a").height, 6);
  const tops = layout.ticks.map((tick) => tick.top);
  for (let index = 1; index < tops.length; index += 1) assert.ok(tops[index] - tops[index - 1] >= 48);
  assert.equal(tops[0], 0);
});

test("an empty run lays out to nothing", () => {
  assert.deepEqual(layoutTimeline([], [], layoutOptions), { height: 0, rows: [], blocks: [], ticks: [] });
});

// ---------- verification rows ----------

const ROW = { version: 1, sessionId: "b3c7-1", sessionStatus: "unsealed", superseded: false, worktree: "nm-3371-thr_k6a3perpsj", headSha: "b3c75c24", baseSha: "d9e4", host: { bbHostId: "host_mbp", label: "Peters-MacBook-Pro" }, commandId: "02-browser-e2e", requirement: "browser-e2e", script: "e2e:storage", startedAt: "2026-11-30T19:30:40.633Z", finishedAt: "2026-11-30T20:34:36.678Z", elapsedMs: 3836051, exitCode: 1, status: "failed", heavyGateWaitMs: 289, leaseWaitMs: 887393 };

test("verification rows tie to their thread through the worktree name and skip junk lines", () => {
  const stdout = [JSON.stringify(ROW), "112 command row(s) from 45 session(s)", JSON.stringify({ ...ROW, commandId: "01-build", requirement: "application-build", status: "passed", worktree: "main", startedAt: "2026-11-30T19:28:52.012Z", leaseWaitMs: null }), "{}", ""].join("\n");
  const { rows, skipped } = parseVerificationRows(stdout);
  assert.equal(skipped, 2);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].threadId, "thr_k6a3perpsj");
  assert.equal(rows[0].leaseWaitMs, 887393);
  assert.equal(rows[0].hostLabel, "Peters-MacBook-Pro");
  assert.equal(rows[1].threadId, null);
  const sessions = receiptSessions(rows);
  assert.equal(sessions.length, 1);
  assert.deepEqual([sessions[0].passed, sessions[0].failed, sessions[0].requirements], [1, 1, ["browser-e2e", "application-build"]]);
});

// ---------- the metrics contract ----------

const FIXTURE = readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8");

test("the contract fixture parses as version 1", () => {
  const parsed = parseMetrics(FIXTURE);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.metrics.series.days.length, 7);
  assert.equal(parsed.metrics.totals.prsMerged, 53);
  assert.equal(parsed.metrics.cycleTime.kickoffToMerge.medianMs, 15840000);
});

test("the draft's empty cycle-time objects and short series are accepted and padded", () => {
  const draft = JSON.parse(FIXTURE);
  draft.cycleTime.prToReady = {};
  draft.series.prsMerged = [1, 2];
  delete draft.series.runsStarted;
  draft.extraFieldFromFv7 = { anything: true };
  const parsed = parseMetrics(JSON.stringify(draft));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.metrics.cycleTime.prToReady.medianMs, null);
  assert.deepEqual(parsed.metrics.series.prsMerged, [1, 2, 0, 0, 0, 0, 0]);
  assert.deepEqual(parsed.metrics.series.runsStarted, [0, 0, 0, 0, 0, 0, 0]);
});

test("a wrong version or non-JSON output is an error the page can show", () => {
  const wrong = parseMetrics(JSON.stringify({ ...JSON.parse(FIXTURE), version: 2 }));
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /contract version 1 at version/);
  assert.equal(parseMetrics("npm ERR! missing script: metrics:factory").ok, false);
});

test("output that starts with npm's banner gets a hint to run it with --silent", () => {
  const banner = `\n> npi-manager@0.1.0 metrics:factory\n> node scripts/factory-metrics.mjs --since 7d --json\n\n${FIXTURE}`;
  const parsed = parseMetrics(banner);
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /npm's banner/);
  assert.ok(parsed.error.includes(METRICS_COMMAND_EXAMPLE));
  assert.equal(METRICS_COMMAND_EXAMPLE, "npm run --silent metrics:factory -- --since {since} --until {until} --json");
  // Other output that is not JSON gets no npm hint.
  const other = parseMetrics("Error: cannot read the database");
  assert.equal(other.ok, false);
  assert.doesNotMatch(other.error, /--silent/);
});

/**
 * A report with the named sections marked unavailable and zeroed, as a host
 * that cannot read them sends it, with one note.
 */
function reportWithout(sections, note) {
  const draft = JSON.parse(FIXTURE);
  const zeros = draft.series.days.map(() => 0);
  const coverage = { pullRequests: "complete", bbActivity: "complete", verification: "complete", bbActivityAndPullRequests: "complete" };
  for (const section of sections) coverage[section] = "unavailable";
  // The figures that need both sources go with either one.
  if (sections.includes("pullRequests") || sections.includes("bbActivity")) coverage.bbActivityAndPullRequests = "unavailable";
  if (coverage.bbActivityAndPullRequests === "unavailable") {
    draft.totals.humanTurnsPerMergedPr = null;
    draft.cycleTime.kickoffToPr = { medianMs: null, p75Ms: null, n: null };
    draft.cycleTime.kickoffToMerge = { medianMs: null, p75Ms: null, n: null };
  }
  if (sections.includes("pullRequests")) {
    draft.series.prsOpened = zeros;
    draft.series.prsMerged = zeros;
    draft.totals.prsOpened = 0;
    draft.totals.prsMerged = 0;
    draft.cycleTime.prToReady = { medianMs: null, p75Ms: null, n: null };
    draft.cycleTime.readyToMerge = { medianMs: null, p75Ms: null, n: null };
  }
  if (sections.includes("bbActivity")) {
    draft.series.runsStarted = zeros;
    draft.series.humanTurns = draft.series.days.map(() => ({ start: 0, steer: 0, recover: 0, review: 0 }));
    draft.runsBySeat = [];
  }
  if (sections.includes("verification")) {
    draft.series.verification = draft.series.days.map(() => ({ passed: 0, failed: 0 }));
    draft.verificationByRequirement = [];
  }
  draft.coverage = coverage;
  draft.coverageNotes = [note];
  return parseMetrics(JSON.stringify(draft)).metrics;
}
const host = (hostId, hostLabel, metrics) => ({ hostId, hostLabel, metrics });

const ALL_COMPLETE = { pullRequests: "complete", bbActivity: "complete", verification: "complete", bbActivityAndPullRequests: "complete", spending: "complete", scorers: "complete" };

test("a document without coverage is complete, and an unknown coverage value is unavailable", () => {
  assert.deepEqual(parseMetrics(FIXTURE).metrics.coverage, ALL_COMPLETE);
  const odd = JSON.parse(FIXTURE);
  odd.coverage = { bbActivity: "partial" };
  assert.deepEqual(parseMetrics(JSON.stringify(odd)).metrics.coverage, { pullRequests: "complete", bbActivity: "unavailable", verification: "complete", bbActivityAndPullRequests: "unavailable", spending: "complete", scorers: "complete" });
  odd.coverage = "partial";
  assert.deepEqual(parseMetrics(JSON.stringify(odd)).metrics.coverage, { pullRequests: "unavailable", bbActivity: "unavailable", verification: "unavailable", bbActivityAndPullRequests: "unavailable", spending: "unavailable", scorers: "unavailable" });
});

test("FV-7's committed sample (npi-manager PR #3835 at 0a46802b3) parses with all four sections complete", () => {
  const parsed = parseMetrics(readFileSync(new URL("./fixtures/factory-metrics-v1.json", import.meta.url), "utf8"));
  assert.equal(parsed.ok, true);
  // It predates spending and scorers, so those read as unavailable, not as zero.
  assert.deepEqual(parsed.metrics.coverage, { ...ALL_COMPLETE, spending: "unavailable", scorers: "unavailable" });
  assert.equal(parsed.metrics.totals.humanTurnsPerMergedPr, 2);
});

test("the figures that need both sources are complete only when the report says so and both sources are", () => {
  const coverageOf = (coverage) => {
    const draft = JSON.parse(FIXTURE);
    draft.coverage = coverage;
    return parseMetrics(JSON.stringify(draft)).metrics.coverage.bbActivityAndPullRequests;
  };
  // A report that leaves the key out derives it from the two sources.
  assert.equal(coverageOf({ pullRequests: "complete", bbActivity: "complete", verification: "complete" }), "complete");
  assert.equal(coverageOf({ pullRequests: "unavailable", bbActivity: "complete", verification: "complete" }), "unavailable");
  assert.equal(coverageOf({ pullRequests: "complete", bbActivity: "unavailable", verification: "complete" }), "unavailable");
  // Marked unavailable, it is unavailable even when both sources are complete.
  assert.equal(coverageOf({ ...ALL_COMPLETE, bbActivityAndPullRequests: "unavailable" }), "unavailable");
  // A report that calls it complete while one source is unavailable is not believed.
  assert.equal(coverageOf({ ...ALL_COMPLETE, pullRequests: "unavailable" }), "unavailable");
});

test("with GitHub down on the BB server host, no host has the figures that need both, though each source comes from one", () => {
  // The Mac mini is the BB server host and could not read GitHub; the MacBook Pro has pull requests but no BB activity.
  const mini = host("host_mini", "Mac mini", reportWithout(["pullRequests"], "bbActivityAndPullRequests: needs pullRequests."));
  const mbp = host("host_mbp", "MacBook Pro", reportWithout(["bbActivity"], "bbActivityAndPullRequests: needs bbActivity."));
  const sources = dashboardSources(mini, [mini, mbp]);
  assert.equal(sources.pullRequests.kind, "host");
  assert.equal(sources.pullRequests.hostLabel, "MacBook Pro");
  assert.deepEqual(sources.bbActivity, { kind: "own" });
  assert.equal(sources.bbActivityAndPullRequests.kind, "unavailable", "never stitched together from two reports");
  assert.deepEqual(sources.bbActivityAndPullRequests.notes, ["bbActivityAndPullRequests: needs pullRequests.", "bbActivityAndPullRequests: needs bbActivity."]);
});

for (const section of ["pullRequests", "bbActivity", "bbActivityAndPullRequests"]) {
  test(`${section}: one host unavailable takes the complete host's report whole; every host unavailable reads unavailable`, () => {
    const full = parseMetrics(FIXTURE).metrics;
    const mbp = host("host_mbp", "MacBook Pro", reportWithout([section], `${section} is not on this host.`));
    const mini = host("host_mini", "Mac mini", full);

    // One host unavailable: the section comes from the other report, by reference, never summed with zeros.
    const fromMbp = dashboardSources(mbp, [mbp, mini])[section];
    assert.equal(fromMbp.kind, "host");
    assert.equal(fromMbp.hostLabel, "Mac mini");
    assert.equal(fromMbp.metrics, full);
    assert.deepEqual(dashboardSources(mini, [mbp, mini])[section], { kind: "own" });
    // The other sections stay the report's own.
    const other = section === "pullRequests" ? "bbActivity" : "pullRequests";
    assert.deepEqual(dashboardSources(mbp, [mbp, mini])[other], { kind: "own" });

    // Every host unavailable: no numbers, and every report's note.
    const miniToo = host("host_mini", "Mac mini", reportWithout([section], `${section} could not be read: HTTP 503.`));
    const none = dashboardSources(mbp, [mbp, miniToo])[section];
    assert.equal(none.kind, "unavailable");
    assert.deepEqual(none.notes, [`${section} is not on this host.`, `${section} could not be read: HTTP 503.`]);
  });
}

test("verification: totals only the hosts that report it complete, names the missing ones, and is unavailable when none do", () => {
  const full = parseMetrics(FIXTURE).metrics;
  const mini = host("host_mini", "Mac mini", full);
  const mbpFull = host("host_mbp", "MacBook Pro", full);
  const mbpMissing = host("host_mbp", "MacBook Pro", reportWithout(["verification"], "Receipts could not be read."));

  // Both complete: the series is the sum of the two hosts, and the table lists each host's rows.
  const both = dashboardSources(mini, [mini, mbpFull]).verification;
  assert.deepEqual(both.hosts, ["Mac mini", "MacBook Pro"]);
  assert.deepEqual(both.missing, []);
  assert.deepEqual(both.days, full.series.days);
  assert.deepEqual(both.series, full.series.verification.map((day) => ({ passed: day.passed * 2, failed: day.failed * 2 })));
  assert.equal(both.rows.length, full.verificationByRequirement.length * 2);

  // One host unavailable: its zeros are left out of the total, and it is named with its note.
  const one = dashboardSources(mbpMissing, [mbpMissing, mini]).verification;
  assert.deepEqual(one.hosts, ["Mac mini"]);
  assert.deepEqual(one.missing, [{ hostLabel: "MacBook Pro", notes: ["Receipts could not be read."] }]);
  assert.deepEqual(one.series, full.series.verification);
  assert.ok(one.rows.every((row) => row.hostLabel === "Mac mini"));

  // Every host unavailable: nothing to total, and both hosts named.
  const miniMissing = host("host_mini", "Mac mini", reportWithout(["verification"], "The receipt store is locked."));
  const none = dashboardSources(mbpMissing, [mbpMissing, miniMissing]).verification;
  assert.deepEqual(none.hosts, []);
  assert.deepEqual(none.series, []);
  assert.deepEqual(none.rows, []);
  assert.deepEqual(none.missing.map((entry) => entry.hostLabel), ["MacBook Pro", "Mac mini"]);
});

// ---------- runs, end to end from events ----------

function activityFrom(id, events, settled = true, hasParent = false) {
  return deriveActivity(id, events.map((event) => slimEvent(event, { hasParent })).filter(Boolean), settled);
}
function snapshot(overrides) {
  return {
    now: T0 + 10 * HOUR,
    threads: [],
    activities: new Map(),
    desks: new Map([["thr_chief", { threadId: "thr_chief", botName: "Chief" }]]),
    projectNames: new Map([["proj_npi", "npi-manager"]]),
    hostNames: new Map([["host_mbp", "MacBook Pro"]]),
    trail: new Map(),
    openDecisions: [],
    blockedKeys: new Set(),
    blockedNotes: new Map(),
    prs: new Map(),
    taskLabels: new Map(),
    ...overrides,
  };
}

test("a run row says who started it, when, where, its status and its pull request", () => {
  resetSeq();
  const lead = thread("thr_lead", { parentId: "thr_chief", title: "Ship the ledger (NM-10)" });
  const build = thread("thr_build", { parentId: "thr_lead", title: "Build ledger slice (NM-11)", createdAt: T0 + MIN, status: "active", environmentId: "env_b" });
  const activities = new Map([
    ["thr_lead", activityFrom("thr_lead", [raw.request(T0, { source: "spawn" }), raw.started(T0), raw.completed(T0 + 5 * MIN)], true, true)],
    ["thr_build", activityFrom("thr_build", [raw.request(T0 + MIN, { source: "spawn" }), raw.started(T0 + MIN)], false, true)],
  ]);
  const pr = { number: 3786, url: "https://github.com/o/r/pull/3786", title: "Ledger", state: "draft", inMergeQueue: false };
  const index = buildIndex(snapshot({ threads: [thread("thr_chief"), lead, build], activities, prs: new Map([["env_b", pr]]) }));
  const [run] = listRuns(index);
  assert.equal(run.rootId, "thr_lead");
  assert.deepEqual(run.starter, { kind: "desk", label: "Chief desk" });
  assert.equal(run.status, "running");
  assert.equal(run.statusReason, "Now in Build");
  assert.equal(run.taskKey, "NM-10");
  assert.equal(run.projectName, "npi-manager");
  assert.equal(run.hostLabel, "MacBook Pro");
  assert.equal(run.pr.number, 3786);
  assert.equal(run.threadCount, 2);
});

test("a pending question anywhere in the run makes it wait on you", () => {
  resetSeq();
  const root = thread("thr_root", { title: "Fix ingest" });
  const child = thread("thr_child", { parentId: "thr_root", title: "Build the fix", hasPendingInteraction: true, status: "active" });
  const index = buildIndex(snapshot({ threads: [root, child], activities: new Map() }));
  const run = summarize(index, "thr_root");
  assert.equal(run.status, "waiting");
  assert.equal(run.statusReason, "A question in Build the fix");
});

test("an open decision under the run's task, a Trail gate, or the blocked label each show in the status", () => {
  const root = thread("thr_root", { title: "Publish the fork (NM-3430)" });
  const decided = buildIndex(snapshot({ threads: [root], openDecisions: [{ key: "NM-3500", title: "How to publish", parentKey: "NM-3430" }] }));
  assert.equal(summarize(decided, "thr_root").statusReason, "Decision NM-3500: How to publish");
  const gated = buildIndex(snapshot({ threads: [root], trail: new Map([["thr_root", { needsYou: true, gateSummary: "Approve the deploy", steps: [] }]]) }));
  assert.equal(summarize(gated, "thr_root").statusReason, "Trail gate: Approve the deploy");
  const blocked = buildIndex(snapshot({ threads: [root], blockedKeys: new Set(["NM-3430"]) }));
  assert.equal(summarize(blocked, "thr_root").status, "blocked");
  const failed = buildIndex(snapshot({ threads: [{ ...root, status: "error" }], blockedKeys: new Set(["NM-3430"]) }));
  assert.equal(summarize(failed, "thr_root").status, "failed");
});

test("the run page lays turns and verification commands in columns and names the wait", () => {
  resetSeq();
  const root = thread("thr_root00001", { title: "Fix ingest (NM-20)" });
  const child = thread("thr_child0001", { parentId: "thr_root00001", title: "Review the ingest fix", createdAt: T0 + MIN });
  const activities = new Map([
    ["thr_root00001", activityFrom("thr_root00001", [raw.request(T0), raw.started(T0), raw.completed(T0 + 10 * MIN), raw.question(T0 + 10 * MIN, "pint_1", "pending", "Merge now?"), raw.question(T0 + 3 * HOUR, "pint_1", "resolved"), raw.request(T0 + 3 * HOUR), raw.started(T0 + 3 * HOUR), raw.completed(T0 + 3 * HOUR + 5 * MIN)])],
    ["thr_child0001", activityFrom("thr_child0001", [raw.request(T0 + MIN, { source: "spawn" }), raw.started(T0 + MIN), raw.completed(T0 + 8 * MIN)], true, true)],
  ]);
  const index = buildIndex(snapshot({ threads: [root, child], activities }));
  const row = { commandId: "01-build", sessionId: "s1", threadId: "thr_root00001", worktree: "nm-20-thr_root00001", requirement: "application-build", script: "build", headSha: "abc", hostLabel: null, startedAt: T0 + 3 * HOUR + MIN, finishedAt: T0 + 3 * HOUR + 3 * MIN, status: "passed", leaseWaitMs: null, sessionStatus: "sealed", superseded: false };
  const detail = runDetail(index, "thr_root00001", { verification: [row], decisions: [], screenshots: [], unavailable: [] });
  assert.deepEqual(detail.blocks.map((entry) => [entry.column, entry.kind]), [["lead", "turn"], ["review", "turn"], ["lead", "turn"], ["qualify", "verification"]]);
  assert.equal(detail.gaps.length, 1);
  assert.equal(detail.gaps[0].reason, "question");
  assert.equal(detail.gaps[0].detail, "Merge now?");
  assert.deepEqual(detail.agents.map((agent) => [agent.threadId, agent.column, agent.turns]), [["thr_root00001", "lead", 2], ["thr_child0001", "review", 1]]);
  assert.equal(detail.artifacts.receipts[0].passed, 1);
  assert.equal(detail.metadata.find((entry) => entry.label === "Task").value, "NM-20");
});

test("a pull request in the merge queue keeps an idle run in flight and names the trailing wait", () => {
  resetSeq();
  const root = thread("thr_root00002", { title: "Merge the ledger (NM-30)" });
  const activities = new Map([["thr_root00002", activityFrom("thr_root00002", [raw.request(T0), raw.started(T0), raw.completed(T0 + 20 * MIN)])]]);
  const queued = { number: 3790, url: "https://github.com/o/r/pull/3790", title: "Ledger", state: "open", inMergeQueue: true };
  const index = buildIndex(snapshot({ threads: [root], activities, prs: new Map([["env_thr_root00002", queued]]) }));
  const run = summarize(index, "thr_root00002");
  assert.equal(run.status, "running");
  assert.equal(run.statusReason, "PR #3790 is queued for merge");
  const detail = runDetail(index, "thr_root00002", { verification: [], decisions: [], screenshots: [], unavailable: [] });
  assert.equal(detail.gaps.at(-1).reason, "merge-queue");
  assert.equal(detail.gaps.at(-1).open, true);

  const merged = buildIndex(snapshot({ threads: [root], activities, prs: new Map([["env_thr_root00002", { ...queued, state: "merged" }]]) }));
  assert.equal(summarize(merged, "thr_root00002").status, "complete");
  assert.equal(summarize(merged, "thr_root00002").statusReason, "PR #3790 merged");
});

// ---------- the scrolling timeline ----------

test("spans loaded one after another merge into one timeline, each block and gap once", async () => {
  const { mergeSpans } = await import("../src/timeline.ts");
  const block = (id, start) => ({ id, start });
  const latest = { blocks: [block("b3", 300), block("b2", 200)], gaps: [{ start: 250, end: 260, detail: "latest" }] };
  const earlier = { blocks: [block("b2", 200), block("b1", 100)], gaps: [{ start: 150, end: 160, detail: null }, { start: 250, end: 260, detail: "earlier" }] };
  const merged = mergeSpans([latest, earlier]);
  assert.deepEqual(merged.blocks.map((entry) => entry.id).sort(), ["b1", "b2", "b3"]);
  assert.deepEqual(merged.gaps.map((gap) => [gap.start, gap.detail]), [[150, null], [250, "latest"]], "the later span's copy wins, in time order");
});

test("at the scroll scale a short turn is readable and never covers the next one in its column", async () => {
  const { SCROLL_SCALE, layoutTimeline } = await import("../src/timeline.ts");
  const turn = (id, startMin, endMin) => ({ id, threadId: `thr_${id}`, column: "qualify", kind: "turn", start: T0 + startMin * MIN, end: T0 + endMin * MIN, tone: "done", title: id, detail: "", leaseWaitMs: null });
  // Three agents' one-minute turns two minutes apart: by time they never overlap, but each is drawn at the floor height.
  const layout = layoutTimeline([turn("a", 0, 1), turn("b", 2, 3), turn("c", 4, 5)], [], { now: T0 + 10 * MIN, ...SCROLL_SCALE });
  for (const block of layout.blocks) assert.ok(block.height >= SCROLL_SCALE.minBlockPx);
  const drawn = layout.blocks.map((block) => ({ id: block.id, lane: block.lane, top: block.top, bottom: block.top + block.height }));
  for (const left of drawn) {
    for (const right of drawn) {
      if (left.id < right.id && left.lane === right.lane) assert.ok(left.bottom <= right.top, `${left.id} and ${right.id} share a lane and overlap`);
    }
  }
  assert.ok(Math.max(...layout.blocks.map((block) => block.lanes)) > 1, "overlapping drawn blocks take lanes side by side");
});

test("one thread's back-to-back quick turns draw as one block that lists them, never across a quiet gap", async () => {
  const { SCROLL_SCALE, layoutTimeline } = await import("../src/timeline.ts");
  const at = (minutes) => T0 + minutes * MIN;
  const blocks = [
    block("t1", "qualify", at(0), at(0.5), { threadId: "thr_q" }),
    block("t2", "qualify", at(2), at(2.4), { threadId: "thr_q", tone: "failed" }),
    block("t3", "qualify", at(5), at(6), { threadId: "thr_q" }),
    block("other", "qualify", at(1), at(1.5), { threadId: "thr_r" }),
    block("v1", "qualify", at(3), at(3.2), { threadId: "thr_q", kind: "verification" }),
    block("v2", "qualify", at(3.3), at(3.5), { threadId: "thr_q", kind: "verification" }),
    block("after", "qualify", at(40), at(40.5), { threadId: "thr_q" }),
    block("long1", "build", at(41), at(52), { threadId: "thr_b" }),
    block("long2", "build", at(53), at(60), { threadId: "thr_b" }),
  ];
  const gaps = [{ start: at(6), end: at(40), open: false, reason: null, detail: null }];
  const laid = layoutTimeline(blocks, gaps, { now: at(70), ...SCROLL_SCALE }).blocks;
  const joined = laid.find((entry) => entry.id === "t1");
  assert.deepEqual(joined.members.map((member) => member.id), ["t1", "t2", "t3"]);
  assert.equal(joined.start, at(0));
  assert.equal(joined.end, at(6));
  assert.equal(joined.tone, "failed", "a joined block shows its worst outcome");
  assert.deepEqual(laid.map((entry) => entry.id).sort(), ["after", "long1", "long2", "other", "t1", "v1", "v2"], "another thread, each verification run, a turn after a quiet gap and two long turns that do not overlap when drawn stay apart");
  assert.ok(laid.every((entry) => entry.id === "t1" || entry.members.length === 1));
});
