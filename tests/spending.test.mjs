// Spending: the Factory ledger's token usage priced the way Burn prices it.
// The reconciliation tests compare with tests/fixtures/burn-golden.json, which
// scripts/burn-golden.mjs writes by running Burn's own host entry on the
// transcript lines in tests/fixtures/burn-sessions.json.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, resetSeq, thread } from "./fixtures.mjs";

const { BURN_PRICES, priceOf, recordCost } = await import("../src/pricing.ts");
const { ledgerRecords, spendingReport, threadSpend, tokenCounts, attributeThreads } = await import("../src/spending.ts");
const { slimEvent, deriveActivity } = await import("../src/events.ts");
const { parseMetrics } = await import("../src/metrics.ts");

const SESSIONS = JSON.parse(readFileSync(new URL("./fixtures/burn-sessions.json", import.meta.url), "utf8"));
const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/burn-golden.json", import.meta.url), "utf8"));
const DAY = 86_400_000;
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} is not ${expected}`);

/** One record per transcript call, read the way Burn reads a Claude Code line. */
function transcriptRecords() {
  return SESSIONS.threads.flatMap((entry) =>
    entry.lines.map((line) => {
      const usage = line.message.usage;
      return {
        threadId: entry.threadId,
        at: Date.parse(line.timestamp),
        model: line.message.model,
        uncachedInput: usage.input_tokens,
        cachedInput: usage.cache_read_input_tokens,
        cacheWrite: usage.cache_creation_input_tokens,
        cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
        output: usage.output_tokens,
        perCall: true,
      };
    }),
  );
}

const SINCE = Date.parse("2026-12-01T00:00:00.000Z");
const UNTIL = Date.parse("2026-12-04T00:00:00.000Z");

// ---------- Burn reconciliation ----------

test("the golden file is Burn's own output for the committed transcript lines", () => {
  assert.match(GOLDEN.burnHostSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(GOLDEN.threads.map((entry) => entry.threadId), SESSIONS.threads.map((entry) => entry.threadId));
});

test("spend reconciles with Burn per thread, per thread and UTC day, and in total", () => {
  const records = transcriptRecords();
  const spend = threadSpend(records);
  assert.deepEqual(spend.map((entry) => entry.threadId), GOLDEN.threads.map((entry) => entry.threadId));
  for (const burn of GOLDEN.threads) {
    const ours = spend.find((entry) => entry.threadId === burn.threadId);
    near(ours.costUsd, burn.costUsd, `${burn.threadId} total`);
    assert.deepEqual(ours.days.map((day) => day.day), burn.utcDays.map((day) => day.day), `${burn.threadId} days`);
    for (const day of burn.utcDays) {
      const mine = ours.days.find((entry) => entry.day === day.day);
      near(mine.costUsd, day.costUsd, `${burn.threadId} ${day.day}`);
      assert.deepEqual(
        { uncachedInput: mine.tokens.uncachedInput, cachedInput: mine.tokens.cachedInput, cacheWrite: mine.tokens.cacheWrite, output: mine.tokens.output },
        { uncachedInput: day.tokens.input, cachedInput: day.tokens.cacheRead, cacheWrite: day.tokens.cacheWrite, output: day.tokens.output },
      );
    }
  }

  const report = spendingReport({ since: SINCE, until: UNTIL, records, attribution: new Map(), mergedPrs: 3, coverage: "complete" });
  const burnTotal = GOLDEN.threads.reduce((sum, entry) => sum + entry.costUsd, 0);
  near(report.totals.costUsd, Number(burnTotal.toFixed(6)), "total");
  const burnByDay = new Map();
  for (const entry of GOLDEN.threads) for (const day of entry.utcDays) burnByDay.set(day.day, (burnByDay.get(day.day) ?? 0) + day.costUsd);
  assert.deepEqual(report.series.days, ["2026-12-01", "2026-12-02", "2026-12-03"]);
  report.series.days.forEach((day, index) => near(report.series.costUsd[index], Number((burnByDay.get(day) ?? 0).toFixed(6)), `all threads ${day}`));
  const burnTokens = GOLDEN.threads.reduce((sum, entry) => sum + entry.tokens.input + entry.tokens.output + entry.tokens.cacheRead + entry.tokens.cacheWrite, 0);
  assert.equal(report.totals.tokens.processed, burnTokens);
  near(report.costPerMergedPr, Number((burnTotal / 3).toFixed(6)), "cost per merged PR");
});

test("per model, spend matches Burn's rows, with the [1m] alias priced as its base model", () => {
  const records = transcriptRecords();
  const report = spendingReport({ since: SINCE, until: UNTIL, records, attribution: new Map(), mergedPrs: 0, coverage: "complete" });
  const burnByModel = new Map();
  for (const entry of GOLDEN.threads) {
    for (const row of entry.byModel) {
      const model = row.key.replace(/^claude-code\//, "");
      burnByModel.set(model, (burnByModel.get(model) ?? 0) + row.costUsd);
    }
  }
  for (const [model, cost] of burnByModel) {
    const row = report.byModel.find((entry) => entry.label === model);
    assert.ok(row !== undefined, `no row for ${model}`);
    near(row.costUsd, Number(cost.toFixed(6)), model);
  }
  assert.equal(report.byModel.find((row) => row.label === "claude-opus-5-5[1m]").pricingStatus, "alias");
  assert.equal(report.byModel.find((row) => row.label === "claude-opus-5-5").pricingStatus, "listed");
});

test("a model with no list price costs nothing, keeps its tokens, and marks pricing partial", () => {
  const report = spendingReport({ since: SINCE, until: UNTIL, records: transcriptRecords(), attribution: new Map(), mergedPrs: 3, coverage: "complete" });
  const sol = report.byModel.find((row) => row.label === "gpt-6.2-sol");
  assert.deepEqual([sol.costUsd, sol.tokens, sol.pricingStatus], [0, 9000 + 40000 + 1200, "unknown"]);
  assert.equal(report.pricing.status, "partial");
  assert.deepEqual(report.pricing.unpricedModels, ["gpt-6.2-sol"]);
  assert.equal(report.pricing.unpricedTokens, 50200);
  // Burn reports the same thread at the priced model's cost only.
  near(threadSpend(transcriptRecords()).find((entry) => entry.threadId === "thr_burncccc03").costUsd, GOLDEN.threads[2].costUsd, "unpriced thread");
});

test("Burn's price table and model lookup: exact, then without a [..] suffix, else unknown", () => {
  assert.deepEqual(BURN_PRICES["claude-opus-5-5"], { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
  assert.equal(priceOf("claude-opus-5-5").status, "listed");
  assert.equal(priceOf("claude-opus-5-5[1m]").status, "alias");
  assert.equal(priceOf("gpt-6.2-sol"), null);
  // A price table passed in replaces or adds models, as Burn's `prices` input does.
  const prices = { ...BURN_PRICES, "gpt-6.2-sol": { input: 1, output: 8, cacheRead: 0.1, cacheWrite: 1 } };
  assert.equal(priceOf("gpt-6.2-sol", prices).status, "listed");
});

test("a positive logged cost wins over the estimate, as in Burn; with no price it is the cost", () => {
  const base = { threadId: "thr_x", at: SINCE, uncachedInput: 1_000_000, cachedInput: 1_000_000, cacheWrite: 0, output: 0 };
  const logged = recordCost({ ...base, model: "claude-opus-5-5", loggedCostUsd: 3.5 });
  assert.deepEqual([logged.costUsd, logged.estimatedCostUsd, logged.loggedCostUsd, logged.pricingStatus], [3.5, 4.2, 3.5, "listed"]);
  // Cache savings: cached tokens at the input price less the cache-read price.
  near(logged.cacheSavingsUsd, 3.8, "savings");
  const unpriced = recordCost({ ...base, model: "mystery-1", loggedCostUsd: 0.25 });
  assert.deepEqual([unpriced.costUsd, unpriced.estimatedCostUsd, unpriced.pricingStatus, unpriced.cacheSavingsUsd], [0.25, null, "logged", 0]);
  const zeroLogged = recordCost({ ...base, model: "claude-opus-5-5", loggedCostUsd: 0 });
  assert.equal(zeroLogged.costUsd, 4.2);
});

test("no merged pull requests, or spending that is not complete, gives no cost per merged PR", () => {
  const records = transcriptRecords();
  const none = spendingReport({ since: SINCE, until: UNTIL, records, attribution: new Map(), mergedPrs: 0, coverage: "complete" });
  assert.equal(none.costPerMergedPr, null);
  assert.ok(none.totals.costUsd > 0);
  const unknown = spendingReport({ since: SINCE, until: UNTIL, records, attribution: new Map(), mergedPrs: null, coverage: "complete" });
  assert.equal(unknown.costPerMergedPr, null);
  const partial = spendingReport({ since: SINCE, until: UNTIL, records, attribution: new Map(), mergedPrs: 5, coverage: "unavailable" });
  assert.equal(partial.costPerMergedPr, null);
});

test("the window keeps only its own days, bucketed in UTC like Burn", () => {
  const records = transcriptRecords();
  const report = spendingReport({ since: SINCE + DAY, until: SINCE + 2 * DAY, records, attribution: new Map(), mergedPrs: 1, coverage: "complete" });
  assert.deepEqual(report.series.days, ["2026-12-02"]);
  const burn = GOLDEN.threads.flatMap((entry) => entry.utcDays).filter((day) => day.day === "2026-12-02").reduce((sum, day) => sum + day.costUsd, 0);
  near(report.totals.costUsd, Number(burn.toFixed(6)), "one day");
});

// ---------- the ledger ----------

const CLAUDE_TOTAL = { totalTokens: 22453461, inputTokens: 188, cachedInputTokens: 22357739, cacheReadInputTokens: 21674659, cacheWriteInputTokens: 683080, outputTokens: 95534, reasoningOutputTokens: 0 };
const CODEX_TOTAL = { totalTokens: 16567715, inputTokens: 16525352, cachedInputTokens: 15628800, cacheReadInputTokens: 15628800, cacheWriteInputTokens: 0, outputTokens: 42363, reasoningOutputTokens: 17922 };

test("BB's token usage reads the same way for Claude Code (input excludes the cache) and Codex (input includes it)", () => {
  assert.deepEqual(tokenCounts(CLAUDE_TOTAL), { uncachedInput: 188, cachedInput: 21674659, cacheWrite: 683080, output: 95534 });
  assert.deepEqual(tokenCounts(CODEX_TOTAL), { uncachedInput: 896552, cachedInput: 15628800, cacheWrite: 0, output: 42363 });
  // Without the cache-read and cache-write split, cached input is all cache reads.
  assert.deepEqual(tokenCounts({ totalTokens: 1500, inputTokens: 1000, cachedInputTokens: 600, outputTokens: 500, reasoningOutputTokens: 0 }), { uncachedInput: 400, cachedInput: 600, cacheWrite: 0, output: 500 });
  assert.equal(tokenCounts({ inputTokens: "many" }), null);
});

const usageEvent = (seq, at, total, promptCacheTtlMs) => ({
  seq,
  type: "thread/tokenUsage/updated",
  createdAt: at,
  data: { tokenUsage: { total, last: total, modelContextWindow: 1000000, ...(promptCacheTtlMs === undefined ? {} : { promptCacheTtlMs }) } },
});

test("the indexer keeps BB's cumulative token usage as a slim event, and turns are read as before", () => {
  resetSeq();
  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const slim = slimEvent(usageEvent(7, at, CLAUDE_TOTAL, 3_600_000), { hasParent: false });
  assert.deepEqual(slim, { seq: 7, at, type: "token-usage", uncachedInput: 188, cachedInput: 21674659, cacheWrite: 683080, output: 95534, cacheTtlMs: 3_600_000 });
  assert.equal(slimEvent(usageEvent(8, at, { nonsense: true }), { hasParent: false }), null);
  // A request records the seat BB names for it, when it names one.
  const request = slimEvent(raw.request(at, { execution: { model: "claude-opus-5-5", seat: "ui-author" } }), { hasParent: false });
  assert.equal(request.seat, "ui-author");
  const events = [raw.request(at), raw.started(at + 1), usageEvent(50, at + 2, CLAUDE_TOTAL), raw.completed(at + 3)]
    .map((event) => slimEvent(event, { hasParent: false }))
    .filter(Boolean);
  const activity = deriveActivity("thr_a", events, true);
  assert.equal(activity.turns.length, 1);
  assert.equal(activity.turns[0].outcome, "completed");
});

test("ledger records are the deltas between snapshots, priced by the model asked for, and reconcile with Burn", () => {
  // Burn's thread A, recorded the way BB records it: a cumulative snapshot after each call, one-hour cache writes.
  const lines = SESSIONS.threads[0].lines;
  const events = [{ seq: 1, at: Date.parse(lines[0].timestamp) - 1000, type: "request", requester: "you", model: "claude-opus-5-5", reasoning: "high", text: "go" }];
  const total = { uncachedInput: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
  lines.forEach((line, index) => {
    const usage = line.message.usage;
    total.uncachedInput += usage.input_tokens;
    total.cachedInput += usage.cache_read_input_tokens;
    total.cacheWrite += usage.cache_creation_input_tokens;
    total.output += usage.output_tokens;
    events.push({ seq: 10 + index, at: Date.parse(line.timestamp), type: "token-usage", ...total, cacheTtlMs: 3_600_000 });
  });
  const records = ledgerRecords("thr_burnaaaa01", events);
  assert.equal(records.length, 4);
  assert.deepEqual(records.map((record) => record.model), ["claude-opus-5-5", "claude-opus-5-5", "claude-opus-5-5", "claude-opus-5-5"]);
  const [ours] = threadSpend(records);
  const burn = GOLDEN.threads[0];
  near(ours.costUsd, burn.costUsd, "ledger total");
  for (const day of burn.utcDays) near(ours.days.find((entry) => entry.day === day.day).costUsd, day.costUsd, `ledger ${day.day}`);
});

test("a snapshot lower than the last one starts a new count, and a repeated snapshot adds nothing", () => {
  const events = [
    { seq: 1, at: SINCE, type: "request", requester: "you", model: "claude-sonnet-5-5", reasoning: null, text: "" },
    { seq: 2, at: SINCE + 10, type: "token-usage", uncachedInput: 100, cachedInput: 1000, cacheWrite: 50, output: 20, cacheTtlMs: null },
    { seq: 3, at: SINCE + 20, type: "token-usage", uncachedInput: 100, cachedInput: 1000, cacheWrite: 50, output: 20, cacheTtlMs: null },
    { seq: 4, at: SINCE + 25, type: "request", requester: "you", model: "claude-opus-5-5", reasoning: null, text: "" },
    { seq: 5, at: SINCE + 30, type: "token-usage", uncachedInput: 10, cachedInput: 200, cacheWrite: 0, output: 5, cacheTtlMs: null },
  ];
  const records = ledgerRecords("thr_reset", events);
  assert.deepEqual(
    records.map((record) => [record.model, record.uncachedInput, record.cachedInput, record.cacheWrite, record.output, record.cacheWrite1h ?? 0]),
    [
      ["claude-sonnet-5-5", 100, 1000, 50, 20, 0],
      ["claude-opus-5-5", 10, 200, 0, 5, 0],
    ],
  );
});

// ---------- attribution ----------

test("spend by seat, stage and epic: the seat BB recorded, the run column, and the task's epic or Unattributed", () => {
  const threads = [
    { ...thread("thr_root"), title: "Build FV-5 (NM-3434)", epic: "NM-3429" },
    { ...thread("thr_build", { parentId: "thr_root" }), title: "Implement the Spending tab", seat: "ui-author" },
    { ...thread("thr_review", { parentId: "thr_root" }), title: "Review the Spending tab" },
    { ...thread("thr_loose"), title: "Answer a question" },
  ];
  const attribution = attributeThreads(threads);
  assert.deepEqual(attribution.get("thr_root"), { seat: "Unknown", stage: "Lead", epic: "NM-3429" });
  assert.deepEqual(attribution.get("thr_build"), { seat: "ui-author", stage: "Build", epic: "NM-3429" });
  assert.deepEqual(attribution.get("thr_review"), { seat: "Unknown", stage: "Review", epic: "NM-3429" });
  assert.deepEqual(attribution.get("thr_loose"), { seat: "Unknown", stage: "Lead", epic: null });

  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const record = (threadId, output) => ({ threadId, at, model: "claude-opus-5-5", uncachedInput: 0, cachedInput: 0, cacheWrite: 0, output });
  const report = spendingReport({
    since: SINCE,
    until: UNTIL,
    records: [record("thr_root", 1_000_000), record("thr_build", 2_000_000), record("thr_review", 500_000), record("thr_loose", 250_000)],
    attribution,
    mergedPrs: 2,
    coverage: "complete",
  });
  assert.deepEqual(report.byStage.map((row) => [row.label, row.costUsd]), [["Lead", 25], ["Build", 40], ["Review", 10], ["Qualify and merge", 0]]);
  // Largest first, with the bucket for spend nobody could attribute last.
  assert.deepEqual(report.bySeat.map((row) => [row.label, row.costUsd]), [["ui-author", 40], ["Unknown", 35]]);
  assert.deepEqual(report.byEpic.map((row) => [row.label, row.costUsd]), [["NM-3429", 70], ["Unattributed", 5]]);
  assert.equal(report.byEpic.reduce((sum, row) => sum + row.share, 0).toFixed(4), "1.0000");
  assert.equal(report.costPerMergedPr, 37.5);
});

// ---------- the script ----------

const SCRIPT = fileURLToPath(new URL("../scripts/factory-spending.mjs", import.meta.url));

function runScript(args, input) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: "utf8" });
  return { ...result, json: result.status === 0 ? JSON.parse(result.stdout) : null };
}

test("scripts/factory-spending.mjs prints the spending section for a ledger, the same every run", () => {
  const input = JSON.stringify({
    window: { since: "2026-12-01T00:00:00.000Z", until: "2026-12-04T00:00:00.000Z" },
    mergedPrs: 3,
    records: transcriptRecords().map((record) => ({ ...record, at: new Date(record.at).toISOString() })),
    threads: [{ id: "thr_burnaaaa01", parentId: null, title: "Lead the epic", epic: "NM-1" }],
  });
  const first = runScript([], input);
  assert.equal(first.status, 0, first.stderr);
  const second = runScript([], input);
  assert.equal(first.stdout, second.stdout);
  const burnTotal = GOLDEN.threads.reduce((sum, entry) => sum + entry.costUsd, 0);
  near(first.json.totals.costUsd, Number(burnTotal.toFixed(6)), "script total");
  // Threads the ledger has no facts for still count, under Unattributed, which always comes last.
  assert.deepEqual(first.json.byEpic.map((row) => row.label), ["NM-1", "Unattributed"]);
  // The section drops straight into a metrics document.
  const doc = JSON.parse(readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8"));
  doc.spending = first.json;
  const parsed = parseMetrics(JSON.stringify(doc));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.metrics.coverage.spending, "complete");
  near(parsed.metrics.spending.totals.costUsd, first.json.totals.costUsd, "parsed total");
});

test("the script reads the ledger as the index stores it, raw BB events included, and per thread on request", () => {
  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const input = JSON.stringify({
    window: { since: "2026-12-01T00:00:00.000Z", until: "2026-12-04T00:00:00.000Z" },
    mergedPrs: 0,
    threads: [{ id: "thr_codexaaaa", parentId: null, title: "Build it" }],
    events: {
      thr_codexaaaa: [
        { seq: 1, type: "client/turn/requested", createdAt: at, data: { initiator: "user", input: [{ type: "text", text: "go" }], execution: { model: "claude-sonnet-5-5" } } },
        usageEvent(9, at + 60_000, { totalTokens: 3_000_000, inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 2_000_000, reasoningOutputTokens: 0 }),
      ],
    },
  });
  const result = runScript([], input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.totals.costUsd, 22);
  assert.equal(result.json.costPerMergedPr, null);
  const byThread = runScript(["--by-thread"], input);
  assert.equal(byThread.status, 0, byThread.stderr);
  assert.deepEqual(byThread.json.threads.map((entry) => [entry.threadId, entry.costUsd]), [["thr_codexaaaa", 22]]);
});

test("the script fails with a message on stderr, and nothing on stdout, for input it cannot read", () => {
  const result = runScript([], "not json");
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /spending/i);
});
