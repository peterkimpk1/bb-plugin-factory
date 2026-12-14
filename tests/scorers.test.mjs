// Script scorers: first-pass verification rate, review rounds to acceptance
// and reverted pull requests. Each is a pure function and a script that
// prints JSON.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { firstPassVerification, reviewRounds, revertedPullRequests, scorersReport, distribution } = await import("../src/scorers.ts");
const { parseMetrics } = await import("../src/metrics.ts");

const at = (minutes) => new Date(Date.parse("2026-12-02T09:00:00.000Z") + minutes * 60_000).toISOString();

// ---------- first-pass verification ----------

const VERIFICATION = [
  // PR 1: everything passed the first time.
  { unit: "pr:1", requirement: "typecheck", status: "passed", startedAt: at(0) },
  { unit: "pr:1", requirement: "database", status: "passed", startedAt: at(5) },
  // PR 2: the database failed, then passed.
  { unit: "pr:2", requirement: "typecheck", status: "passed", startedAt: at(0) },
  { unit: "pr:2", requirement: "database", status: "failed", startedAt: at(3) },
  { unit: "pr:2", requirement: "database", status: "passed", startedAt: at(9) },
  // PR 3: a superseded failure and an unfinished run do not count; it passed first.
  { unit: "pr:3", requirement: "typecheck", status: "failed", startedAt: at(0), superseded: true },
  { unit: "pr:3", requirement: "typecheck", status: "incomplete", startedAt: at(1) },
  { unit: "pr:3", requirement: "typecheck", status: "passed", startedAt: at(2) },
  // PR 4: only failures.
  { unit: "pr:4", requirement: "build", status: "failed", startedAt: at(0) },
  // PR 5: only an unfinished run, so it was never verified.
  { unit: "pr:5", requirement: "build", status: "incomplete", startedAt: at(0) },
  // PR 6: rows out of order still read by start time; a later failure after the first pass is not a first-pass miss.
  { unit: "pr:6", requirement: "build", status: "failed", startedAt: at(20) },
  { unit: "pr:6", requirement: "build", status: "passed", startedAt: at(10) },
];

test("first-pass verification: verified units whose every requirement passed before any failure", () => {
  assert.deepEqual(firstPassVerification(VERIFICATION), { passedFirstPass: 3, total: 5, rate: 0.6 });
  assert.deepEqual(firstPassVerification([]), { passedFirstPass: 0, total: 0, rate: null });
});

// ---------- review rounds ----------

const REVIEWS = [
  // Accepted on the first round.
  { unit: "pr:1", at: at(0), verdict: "accepted" },
  // Two rounds of changes, accepted on the third; a later verdict does not add a round.
  { unit: "pr:2", at: at(0), verdict: "changes-requested" },
  { unit: "pr:2", at: at(30), verdict: "changes-requested" },
  { unit: "pr:2", at: at(60), verdict: "approved" },
  { unit: "pr:2", at: at(90), verdict: "changes-requested" },
  // Rows out of order: accepted on the second round.
  { unit: "pr:3", at: at(40), verdict: "accepted" },
  { unit: "pr:3", at: at(10), verdict: "rejected" },
  // Never accepted: not in the sample.
  { unit: "pr:4", at: at(0), verdict: "changes-requested" },
  // Accepted on the second round.
  { unit: "pr:5", at: at(0), verdict: "changes-requested" },
  { unit: "pr:5", at: at(5), verdict: "APPROVED" },
];

test("review rounds to acceptance: median, p75 and sample size over accepted units only", () => {
  // Rounds are 1, 3, 2, 2: median 2, p75 2.
  assert.deepEqual(reviewRounds(REVIEWS), { median: 2, p75: 2, n: 4 });
  // Restricted to merged units.
  assert.deepEqual(reviewRounds(REVIEWS, ["pr:1", "pr:2"]), { median: 2, p75: 3, n: 2 });
  assert.deepEqual(reviewRounds([]), { median: null, p75: null, n: 0 });
});

test("the distribution matches FV-7's: the median averages the middle pair, p75 is the nearest rank", () => {
  assert.deepEqual(distribution([4, 1, 3, 2]), { median: 2.5, p75: 3, n: 4 });
  assert.deepEqual(distribution([5]), { median: 5, p75: 5, n: 1 });
  assert.deepEqual(distribution([]), { median: null, p75: null, n: 0 });
});

// ---------- reverted pull requests ----------

const SINCE = "2026-12-01T00:00:00.000Z";
const UNTIL = "2026-12-08T00:00:00.000Z";
const PULLS = [
  { number: 101, title: "Add the Spending tab", mergedAt: "2026-12-02T10:00:00Z", mergeCommitSha: "aaaaaaa1111111111111111111111111111111aa" },
  // Reverted by GitHub's revert button: title and body name it.
  { number: 102, title: "Revert \"Add the Spending tab\"", mergedAt: "2026-12-03T10:00:00Z", body: "Reverts peterkimpk1/bb-plugin-factory#101", mergeCommitSha: "bbbbbbb2222222222222222222222222222222bb" },
  { number: 103, title: "Speed up the run index", mergedAt: "2026-12-02T12:00:00Z", mergeCommitSha: "ccccccc3333333333333333333333333333333cc" },
  // Reverted by a commit on main that names its merge commit.
  { number: 104, title: "Rename the seats", mergedAt: "2026-12-04T09:00:00Z", mergeCommitSha: "ddddddd4444444444444444444444444444444dd" },
  // A revert pull request that never merged reverts nothing.
  { number: 105, title: "Revert \"Speed up the run index\"", mergedAt: null, body: "Reverts peterkimpk1/bb-plugin-factory#103" },
  // Merged before the window: its later revert is not in the rate.
  { number: 90, title: "Old change", mergedAt: "2026-11-20T09:00:00Z", mergeCommitSha: "eeeeeee5555555555555555555555555555555ee" },
  { number: 106, title: "Revert \"Old change\"", mergedAt: "2026-12-05T09:00:00Z" },
  // Never merged.
  { number: 107, title: "Draft idea", mergedAt: null },
];
const COMMITS = [
  { sha: "fffffff6666666666666666666666666666666ff", message: "Revert \"Rename the seats\"\n\nThis reverts commit ddddddd4444444444444444444444444444444dd.", at: "2026-12-05T10:00:00Z" },
];

test("reverted pull requests: merged in the window and later reverted by a merged PR or a commit", () => {
  const result = revertedPullRequests({ pullRequests: PULLS, commits: COMMITS, since: SINCE, until: UNTIL });
  assert.deepEqual(result, {
    reverted: 2,
    merged: 5,
    rate: 0.4,
    refs: [
      { number: 101, title: "Add the Spending tab", revertedBy: "#102" },
      { number: 104, title: "Rename the seats", revertedBy: "fffffff" },
    ],
  });
  assert.deepEqual(revertedPullRequests({ pullRequests: [], commits: [], since: SINCE, until: UNTIL }), { reverted: 0, merged: 0, rate: null, refs: [] });
});

test("a revert names its pull request by number in its body, even under another title", () => {
  const pulls = [
    { number: 7, title: "Ship it", mergedAt: "2026-12-02T10:00:00Z" },
    { number: 8, title: "Back out the ship", mergedAt: "2026-12-02T11:00:00Z", body: "Reverts #7 because it broke the build." },
  ];
  assert.deepEqual(revertedPullRequests({ pullRequests: pulls, commits: [], since: SINCE, until: UNTIL }).refs, [{ number: 7, title: "Ship it", revertedBy: "#8" }]);
});

test("the combined report holds all three scorers", () => {
  const report = scorersReport({ verification: VERIFICATION, reviews: REVIEWS, pullRequests: PULLS, commits: COMMITS, window: { since: SINCE, until: UNTIL } });
  assert.deepEqual(Object.keys(report), ["firstPassVerification", "reviewRounds", "revertedPullRequests"]);
  assert.equal(report.firstPassVerification.rate, 0.6);
  assert.deepEqual(report.reviewRounds, { median: 2, p75: 2, n: 4 });
  // With `mergedUnits`, review rounds count only those units.
  const merged = scorersReport({ reviews: REVIEWS, mergedUnits: ["pr:1", "pr:2"], window: { since: SINCE, until: UNTIL } });
  assert.deepEqual(merged.reviewRounds, { median: 2, p75: 3, n: 2 });
  // Missing inputs give empty scorers, not an error.
  assert.deepEqual(merged.firstPassVerification, { passedFirstPass: 0, total: 0, rate: null });
  assert.equal(report.revertedPullRequests.reverted, 2);
});

// ---------- the scripts ----------

const INPUT = JSON.stringify({ window: { since: SINCE, until: UNTIL }, verification: VERIFICATION, reviews: REVIEWS, pullRequests: PULLS, commits: COMMITS });
const script = (path) => fileURLToPath(new URL(`../scripts/${path}`, import.meta.url));
function run(path, args = []) {
  const result = spawnSync(process.execPath, [script(path), ...args], { input: INPUT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("scripts/scorers.mjs prints every scorer, or one with --scorer, the same on every run", () => {
  const all = run("scorers.mjs");
  assert.deepEqual(all, scorersReport(JSON.parse(INPUT)));
  assert.deepEqual(run("scorers.mjs"), all);
  assert.deepEqual(run("scorers.mjs", ["--scorer", "first-pass-verification"]), all.firstPassVerification);
  assert.deepEqual(run("scorers.mjs", ["--scorer", "review-rounds"]), all.reviewRounds);
  assert.deepEqual(run("scorers.mjs", ["--scorer", "reverted-prs"]), all.revertedPullRequests);
  // The combined output drops into a metrics document.
  const doc = JSON.parse(readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8"));
  doc.scorers = all;
  const parsed = parseMetrics(JSON.stringify(doc));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.metrics.coverage.scorers, "complete");
  assert.deepEqual(parsed.metrics.scorers.revertedPullRequests.refs, all.revertedPullRequests.refs);
});

test("each scorer has its own script", () => {
  const all = run("scorers.mjs");
  assert.deepEqual(run("scorers/first-pass-verification.mjs"), all.firstPassVerification);
  assert.deepEqual(run("scorers/review-rounds.mjs"), all.reviewRounds);
  assert.deepEqual(run("scorers/reverted-prs.mjs"), all.revertedPullRequests);
});

test("an unknown scorer or unreadable input fails on stderr with nothing on stdout", () => {
  const unknown = spawnSync(process.execPath, [script("scorers.mjs"), "--scorer", "vibes"], { input: INPUT, encoding: "utf8" });
  assert.notEqual(unknown.status, 0);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /vibes/);
  const bad = spawnSync(process.execPath, [script("scorers.mjs")], { input: "{", encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, "");
});

// ---------- review read 1 of PR #23: explicit targets win over titles ----------

test("a revert that names its pull request reverts only that one, whatever the titles", () => {
  const pulls = [
    { number: 5, title: "Update deps", mergedAt: "2026-12-02T10:00:00Z" },
    { number: 6, title: "Update deps", mergedAt: "2026-12-03T10:00:00Z" },
    { number: 7, title: "Revert \"Update deps\"", mergedAt: "2026-12-04T10:00:00Z", body: "Reverts owner/repo#6" },
  ];
  assert.deepEqual(revertedPullRequests({ pullRequests: pulls, commits: [], since: SINCE, until: UNTIL }), {
    reverted: 1,
    merged: 3,
    rate: Number((1 / 3).toFixed(4)),
    refs: [{ number: 6, title: "Update deps", revertedBy: "#7" }],
  });
});

test("a commit that names a merge commit reverts only that pull request, even under a shared title", () => {
  const pulls = [
    { number: 5, title: "Update deps", mergedAt: "2026-12-02T10:00:00Z", mergeCommitSha: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { number: 6, title: "Update deps", mergedAt: "2026-12-03T10:00:00Z", mergeCommitSha: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
  ];
  const commits = [{ sha: "3333333ccccccccccccccccccccccccccccccccc", message: "Revert \"Update deps\"\n\nThis reverts commit 1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.", at: "2026-12-05T10:00:00Z" }];
  assert.deepEqual(revertedPullRequests({ pullRequests: pulls, commits, since: SINCE, until: UNTIL }).refs, [{ number: 5, title: "Update deps", revertedBy: "3333333" }]);
});

test("by title alone, a revert matches only the latest pull request with that title merged before it", () => {
  const pulls = [
    { number: 5, title: "Update deps", mergedAt: "2026-12-02T10:00:00Z" },
    { number: 6, title: "Update deps", mergedAt: "2026-12-03T10:00:00Z" },
    { number: 7, title: "Revert \"Update deps\"", mergedAt: "2026-12-04T10:00:00Z" },
    // Merged after the revert: not what it reverted.
    { number: 8, title: "Update deps", mergedAt: "2026-12-05T10:00:00Z" },
  ];
  assert.deepEqual(revertedPullRequests({ pullRequests: pulls, commits: [], since: SINCE, until: UNTIL }).refs, [{ number: 6, title: "Update deps", revertedBy: "#7" }]);
});

test("first-pass verification and review rounds count each unit once, by its own rows only", () => {
  // Two units share a requirement name; one unit's failure does not touch the other.
  const attempts = [
    { unit: "pr:1", requirement: "build", status: "passed", startedAt: at(0) },
    { unit: "pr:2", requirement: "build", status: "failed", startedAt: at(1) },
    { unit: "pr:2", requirement: "build", status: "passed", startedAt: at(2) },
  ];
  assert.deepEqual(firstPassVerification(attempts), { passedFirstPass: 1, total: 2, rate: 0.5 });
  // Two acceptances on one unit count one sample, at the first.
  const reviews = [
    { unit: "pr:1", at: at(0), verdict: "accepted" },
    { unit: "pr:1", at: at(5), verdict: "accepted" },
    { unit: "pr:2", at: at(0), verdict: "changes-requested" },
    { unit: "pr:2", at: at(5), verdict: "accepted" },
  ];
  assert.deepEqual(reviewRounds(reviews), { median: 1.5, p75: 2, n: 2 });
});

// ---------- NM-3873: the scorers from the run index ----------

const { scorersFromRuns } = await import("../src/scorers.ts");

test("the run index scores this project's runs: receipts per run, review agents per merged run, and reverts among its merges", () => {
  const window = { since: Date.parse("2026-12-01T00:00:00Z"), until: Date.parse("2026-12-08T00:00:00Z") };
  const inside = Date.parse("2026-12-03T00:00:00Z");
  const run = (rootId, overrides = {}) => ({ rootId, projectId: "proj_npi", title: rootId, outcome: null, endedAt: null, reviewRounds: 0, pr: null, workItems: null, verification: [], ...overrides });
  const row = (requirement, status, minutes, overrides = {}) => ({ requirement, status, startedAt: inside + minutes * 60_000, superseded: false, ...overrides });
  const runs = [
    run("thr_a", { outcome: "merged", endedAt: inside, reviewRounds: 2, pr: { number: 10, title: "Add the range picker" }, verification: [row("build", "passed", 0), row("e2e", "failed", 5), row("e2e", "passed", 9)] }),
    run("thr_b", { outcome: "merged", endedAt: inside + 3_600_000, reviewRounds: 1, pr: { number: 11, title: 'Revert "Add the range picker"' }, verification: [row("build", "passed", 0)] }),
    // Unfinished, no pull request: its receipts still count.
    run("thr_c", { verification: [row("build", "passed", 1), row("build", "failed", 2)] }),
    // Merged before the window: neither its merge, its rounds nor its old receipts count.
    run("thr_d", { outcome: "merged", endedAt: window.since - 1, reviewRounds: 4, pr: { number: 9, title: "Old" }, verification: [row("build", "failed", -10 * 24 * 60)] }),
    // A merged run with no review agent is not a review sample.
    run("thr_e", { outcome: "merged", endedAt: inside, reviewRounds: 0, pr: { number: 12, title: "Copy" } }),
    // Another project, and a standing coordinator, never count.
    run("thr_f", { projectId: "proj_other", outcome: "merged", endedAt: inside, reviewRounds: 3, pr: { number: 13, title: "Other" }, verification: [row("build", "failed", 0)] }),
    run("thr_g", { workItems: 12, verification: [row("build", "failed", 0)] }),
  ];
  const scorers = scorersFromRuns(runs, { projectId: "proj_npi", ...window });
  assert.deepEqual(scorers.firstPassVerification, { passedFirstPass: 2, total: 3, rate: 0.6667 });
  assert.deepEqual(scorers.reviewRounds, { median: 1.5, p75: 2, n: 2 });
  assert.deepEqual(scorers.revertedPullRequests, { reverted: 1, merged: 3, rate: 0.3333, refs: [{ number: 10, title: "Add the range picker", revertedBy: "#11" }] });
  const parsed = parseMetrics(JSON.stringify({ ...JSON.parse(readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8")), scorers }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.metrics.scorers, scorers);
});
