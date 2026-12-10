// The metrics contract's optional spending and scorers sections. Every
// version 1 document from before them still parses, and reads them as
// unavailable rather than as zero spend.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { dashboardSources, parseMetrics, sectionReported } = await import("../src/metrics.ts");

const FIXTURE = readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8");
const FV7_SAMPLE = readFileSync(new URL("./fixtures/factory-metrics-v1.json", import.meta.url), "utf8");
const doc = () => JSON.parse(FIXTURE);
const host = (hostId, hostLabel, metrics) => ({ hostId, hostLabel, metrics });
const OLD_COMPLETE = { pullRequests: "complete", bbActivity: "complete", verification: "complete", bbActivityAndPullRequests: "complete" };

test("a version 1 document from before spending and scorers parses as it did, with both sections unavailable", () => {
  const parsed = parseMetrics(FV7_SAMPLE);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.metrics.spending, null);
  assert.equal(parsed.metrics.scorers, null);
  assert.deepEqual(parsed.metrics.coverage, { ...OLD_COMPLETE, spending: "unavailable", scorers: "unavailable" });
  assert.equal(parsed.metrics.totals.humanTurnsPerMergedPr, 2);

  const old = doc();
  delete old.spending;
  delete old.scorers;
  const plain = parseMetrics(JSON.stringify(old));
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.metrics.coverage, { ...OLD_COMPLETE, spending: "unavailable", scorers: "unavailable" });
  assert.equal(plain.metrics.totals.prsMerged, 53);
});

test("the contract fixture carries complete spending and scorers sections", () => {
  const parsed = parseMetrics(FIXTURE);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.metrics.coverage, { ...OLD_COMPLETE, spending: "complete", scorers: "complete" });
  const { spending, scorers } = parsed.metrics;
  assert.equal(spending.series.days.length, spending.series.costUsd.length);
  const daily = spending.series.costUsd.reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(daily - spending.totals.costUsd) < 0.01, "the daily series adds up to the total");
  for (const rows of [spending.bySeat, spending.byStage, spending.byModel, spending.byEpic]) {
    assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.costUsd, 0) - spending.totals.costUsd) < 0.01, "each breakdown adds up to the total");
  }
  assert.deepEqual(spending.byStage.map((row) => row.label), ["Lead", "Build", "Review", "Qualify and merge"]);
  assert.equal(spending.byEpic.at(-1).label, "Unattributed");
  assert.equal(spending.mergedPrs, parsed.metrics.totals.prsMerged);
  assert.ok(Math.abs(spending.costPerMergedPr - spending.totals.costUsd / spending.mergedPrs) < 0.01);
  assert.ok(scorers.firstPassVerification.rate > 0 && scorers.firstPassVerification.rate < 1);
  assert.ok(scorers.reviewRounds.n > 0);
  assert.equal(scorers.revertedPullRequests.refs.length, scorers.revertedPullRequests.reverted);
});

test("a damaged spending or scorers section is dropped and marked unavailable; the rest of the document stands", () => {
  for (const damaged of ["lots", 42, [], { totals: "none" }, null]) {
    const draft = doc();
    draft.spending = damaged;
    draft.scorers = damaged;
    const parsed = parseMetrics(JSON.stringify(draft));
    assert.equal(parsed.ok, true, `spending ${JSON.stringify(damaged)}`);
    assert.equal(parsed.metrics.spending, null);
    assert.equal(parsed.metrics.scorers, null);
    assert.equal(parsed.metrics.coverage.spending, "unavailable");
    assert.equal(parsed.metrics.coverage.scorers, "unavailable");
    assert.equal(parsed.metrics.coverage.pullRequests, "complete");
    assert.equal(parsed.metrics.totals.prsMerged, 53);
  }
});

test("inside a section, bad figures fall back to zero or null, unknown fields are kept out, and short series are padded", () => {
  const draft = doc();
  draft.spending.series.costUsd = [1.5, 2];
  delete draft.spending.series.tokens;
  draft.spending.byModel[0].costUsd = -3;
  draft.spending.costPerMergedPr = "cheap";
  draft.spending.extraFromFv7 = true;
  draft.scorers.reviewRounds = { median: "two" };
  draft.scorers.revertedPullRequests.refs = "none";
  const parsed = parseMetrics(JSON.stringify(draft));
  assert.equal(parsed.ok, true);
  const { spending, scorers } = parsed.metrics;
  const length = spending.series.days.length;
  assert.deepEqual(spending.series.costUsd, [1.5, 2, ...Array.from({ length: length - 2 }, () => 0)]);
  assert.deepEqual(spending.series.tokens, Array.from({ length }, () => 0));
  assert.equal(spending.byModel[0].costUsd, 0);
  assert.equal(spending.costPerMergedPr, null);
  assert.deepEqual(scorers.reviewRounds, { median: null, p75: null, n: null });
  assert.deepEqual(scorers.revertedPullRequests.refs, []);
  assert.equal(parsed.metrics.coverage.spending, "complete");
});

test("coverage: a section marked unavailable, or any value but complete, is unavailable", () => {
  const draft = doc();
  draft.coverage = { ...OLD_COMPLETE, spending: "unavailable", scorers: "partial" };
  const marked = parseMetrics(JSON.stringify(draft)).metrics.coverage;
  assert.deepEqual([marked.spending, marked.scorers], ["unavailable", "unavailable"]);
  draft.coverage = { ...OLD_COMPLETE };
  const left = parseMetrics(JSON.stringify(draft)).metrics.coverage;
  assert.deepEqual([left.spending, left.scorers], ["complete", "complete"], "a key left out of coverage is complete when the section is there");
  draft.coverage = "partial";
  const odd = parseMetrics(JSON.stringify(draft)).metrics.coverage;
  assert.deepEqual([odd.spending, odd.scorers], ["unavailable", "unavailable"]);
});

for (const section of ["spending", "scorers"]) {
  test(`${section}: comes whole from the newest host that has it complete, never summed, and is unavailable with notes when none does`, () => {
    const full = parseMetrics(FIXTURE).metrics;
    const older = doc();
    delete older[section];
    older.coverageNotes = [`${section} is reported by the BB server host.`];
    const mbp = host("host_mbp", "MacBook Pro", parseMetrics(JSON.stringify(older)).metrics);
    const mini = host("host_mini", "Mac mini", full);

    assert.deepEqual(dashboardSources(mini, [mini, mbp])[section], { kind: "own" });
    const borrowed = dashboardSources(mbp, [mbp, mini])[section];
    assert.equal(borrowed.kind, "host");
    assert.equal(borrowed.hostLabel, "Mac mini");
    assert.equal(borrowed.metrics, full);

    const marked = doc();
    marked.coverage = { ...OLD_COMPLETE, [section]: "unavailable" };
    marked.coverageNotes = [`${section} could not be read.`];
    const miniDown = host("host_mini", "Mac mini", parseMetrics(JSON.stringify(marked)).metrics);
    const none = dashboardSources(mbp, [mbp, miniDown])[section];
    assert.equal(none.kind, "unavailable");
    assert.deepEqual(none.notes, [`${section} is reported by the BB server host.`, `${section} could not be read.`]);
  });
}

test("sectionReported tells a project whose metrics command has no spending yet from one where it is unavailable", () => {
  const legacy = host("host_mini", "Mac mini", parseMetrics(FV7_SAMPLE).metrics);
  assert.equal(sectionReported("spending", [legacy]), false);
  assert.equal(sectionReported("scorers", [legacy]), false);
  const marked = doc();
  marked.coverage = { ...OLD_COMPLETE, spending: "unavailable" };
  const down = host("host_mbp", "MacBook Pro", parseMetrics(JSON.stringify(marked)).metrics);
  assert.equal(sectionReported("spending", [legacy, down]), true);
});
