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
const { threadTranscriptRecords } = await import("../src/transcripts.ts");
const { parseMetrics } = await import("../src/metrics.ts");

const SESSIONS = JSON.parse(readFileSync(new URL("./fixtures/burn-sessions.json", import.meta.url), "utf8"));
const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/burn-golden.json", import.meta.url), "utf8"));
const DAY = 86_400_000;
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} is not ${expected}`);
/** Money the section rounds to six decimals, against an unrounded sum: within half of the last digit. */
const nearMoney = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= 5e-7 + 1e-12, `${what}: ${actual} is not ${expected} to six decimals`);

/** A fixture thread's transcript, as the one session file Claude Code writes. */
const sessionOf = (entry) => ({
  sessionId: entry.sessionId,
  files: [{ content: entry.lines.map((line) => JSON.stringify({ sessionId: entry.sessionId, ...line })).join("\n"), subagent: false }],
});
/** What Burn's server asks about a fork: its source thread's sessions, and its creation time. */
function forkOf(entry) {
  const source = SESSIONS.threads.find((other) => other.threadId === entry.sourceThreadId);
  return source === undefined ? null : { parents: [sessionOf(source)], since: Date.parse(entry.createdAt) };
}
/** One record per transcript call, read the way Burn reads a Claude Code thread. */
function transcriptRecords() {
  return SESSIONS.threads.flatMap((entry) => threadTranscriptRecords(entry.threadId, [sessionOf(entry)], forkOf(entry)));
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
  assert.deepEqual(spend.map((entry) => entry.threadId), GOLDEN.threads.map((entry) => entry.threadId).sort());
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
  nearMoney(report.totals.costUsd, burnTotal, "total");
  const burnByDay = new Map();
  for (const entry of GOLDEN.threads) for (const day of entry.utcDays) burnByDay.set(day.day, (burnByDay.get(day.day) ?? 0) + day.costUsd);
  assert.deepEqual(report.series.days, ["2026-12-01", "2026-12-02", "2026-12-03"]);
  report.series.days.forEach((day, index) => nearMoney(report.series.costUsd[index], burnByDay.get(day) ?? 0, `all threads ${day}`));
  const burnTokens = GOLDEN.threads.reduce((sum, entry) => sum + entry.tokens.input + entry.tokens.output + entry.tokens.cacheRead + entry.tokens.cacheWrite, 0);
  assert.equal(report.totals.tokens.processed, burnTokens);
  nearMoney(report.costPerMergedPr, burnTotal / 3, "cost per merged PR");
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
    nearMoney(row.costUsd, cost, model);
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
  nearMoney(report.totals.costUsd, burn, "one day");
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
  data: { tokenUsage: { total, modelContextWindow: 1000000, ...(promptCacheTtlMs === undefined ? {} : { promptCacheTtlMs }) } },
});

test("the indexer keeps BB's cumulative token usage as a slim event, and turns are read as before", () => {
  resetSeq();
  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const slim = slimEvent(usageEvent(7, at, CLAUDE_TOTAL, 3_600_000), { hasParent: false });
  assert.deepEqual(slim, { seq: 7, at, type: "token-usage", uncachedInput: 188, cachedInput: 21674659, cacheWrite: 683080, output: 95534, cacheTtlMs: 3_600_000, turnId: null, runId: null, sessionId: null, last: null });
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
  nearMoney(first.json.totals.costUsd, burnTotal, "script total");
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

// ---------- review read 1 of PR #23: token scope, transcripts, the ledger route ----------
//
// What BB really sends: `thread/tokenUsage/updated` carries `scope: { kind:
// "turn", turnId: "<run>-t<n>" }`, and its `total` adds up the main agent's
// API calls since that provider run began (turns t1..tn of one run), checked
// against the Claude Code transcript of thr_bghhsn944c: run da8ddec1ea-t3's
// total equals the 92 main-session calls of turns t1 to t3, not turn t3's 5.
// BB keeps only the latest such event per thread.

const { claudeTranscriptRecords } = await import("../src/transcripts.ts");
const { readLedger } = await import("../src/ledger.ts");

const scoped = (seq, at, total, turnId, promptCacheTtlMs) => ({ ...usageEvent(seq, at, total, promptCacheTtlMs), scope: { kind: "turn", turnId } });
const claudeTotal = (cacheRead, output, cacheWrite = 0, input = 10) => ({
  totalTokens: input + cacheRead + cacheWrite + output,
  inputTokens: input,
  cachedInputTokens: cacheRead + cacheWrite,
  cacheReadInputTokens: cacheRead,
  cacheWriteInputTokens: cacheWrite,
  outputTokens: output,
  reasoningOutputTokens: 0,
});
const requestSlim = (seq, at, model) => ({ seq, at, type: "request", requester: "you", model, reasoning: null, text: "" });

test("a token event records its turn and provider run from BB's scope", () => {
  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const slim = slimEvent(scoped(9427, at, CLAUDE_TOTAL, "da063ea504-t1", 3_600_000), { hasParent: false });
  assert.equal(slim.turnId, "da063ea504-t1");
  assert.equal(slim.runId, "da063ea504");
  // A thread-scoped report, or one with no scope, is a running thread total.
  assert.equal(slimEvent(usageEvent(9, at, CLAUDE_TOTAL), { hasParent: false }).runId, null);
  // The session id comes from thread/identity.
  const identity = slimEvent({ seq: 10, type: "thread/identity", createdAt: at, scope: { kind: "thread" }, data: { providerThreadId: "e5a620cd-1ac9-4623-89f9-385b26927a13" } }, { hasParent: false });
  assert.deepEqual(identity, { seq: 10, at, type: "identity", sessionId: "e5a620cd-1ac9-4623-89f9-385b26927a13" });
});

test("totals from different provider runs are never subtracted, even when the second is larger", () => {
  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const events = [
    requestSlim(1, at - 1000, "claude-opus-5-5"),
    slimEvent(scoped(20, at, claudeTotal(1_000_000, 5_000), "runaaaaaaa-t1"), { hasParent: false }),
    requestSlim(30, at + 60_000, "claude-opus-5-5"),
    slimEvent(scoped(40, at + 120_000, claudeTotal(1_282_038, 6_576), "runbbbbbbb-t1"), { hasParent: false }),
  ];
  const records = ledgerRecords("thr_runs", events, { providerId: "claude-code" });
  assert.deepEqual(records.map((record) => [record.cachedInput, record.output]), [[1_000_000, 5_000], [1_282_038, 6_576]]);
});

test("within one provider run, later turns and repeated updates add only what is new", () => {
  const at = Date.parse("2026-12-02T10:00:00.000Z");
  const events = [
    requestSlim(1, at, "claude-opus-5-5"),
    slimEvent(scoped(10, at + 1000, claudeTotal(400_000, 2_000), "runaaaaaaa-t1"), { hasParent: false }),
    // The same turn reported again, then the same report read twice.
    slimEvent(scoped(11, at + 2000, claudeTotal(600_000, 3_000), "runaaaaaaa-t1"), { hasParent: false }),
    slimEvent(scoped(11, at + 2000, claudeTotal(600_000, 3_000), "runaaaaaaa-t1"), { hasParent: false }),
    requestSlim(20, at + 3000, "claude-sonnet-5-5"),
    slimEvent(scoped(30, at + 4000, claudeTotal(1_000_000, 4_500), "runaaaaaaa-t2"), { hasParent: false }),
  ];
  const records = ledgerRecords("thr_one_run", events, { providerId: "claude-code" });
  assert.deepEqual(
    records.map((record) => [record.model, record.cachedInput, record.output]),
    [
      ["claude-opus-5-5", 400_000, 2_000],
      ["claude-opus-5-5", 200_000, 1_000],
      ["claude-sonnet-5-5", 400_000, 1_500],
    ],
  );
});

test("the ledger's limits are stated: no long-context tier, a turn dated when BB reported it", () => {
  // A Haiku 5.5 turn of 150k input that crosses UTC midnight: Burn would price each call, at the tier when one passes 100k.
  const end = Date.parse("2026-12-03T00:04:00.000Z");
  const events = [requestSlim(1, end - 600_000, "claude-haiku-5-5"), slimEvent(scoped(5, end, claudeTotal(140_000, 1_000, 0, 10_000), "runhaikuuu-t1"), { hasParent: false })];
  const records = ledgerRecords("thr_haiku", events, { providerId: "claude-code" });
  assert.equal(records.length, 1);
  assert.notEqual(records[0].perCall, true, "a ledger record adds up several calls");
  const cost = recordCost(records[0]);
  // Base rates: 10k * 0.1 + 140k * 0.01 + 1k * 0.5, per million.
  near(cost.costUsd, (10_000 * 0.1 + 140_000 * 0.01 + 1_000 * 0.5) / 1e6, "base-rate turn");
  const report = spendingFromInput({ window: { since: "2026-12-02T00:00:00Z", until: "2026-12-04T00:00:00Z" }, mergedPrs: 1, threads: [{ id: "thr_haiku", parentId: null, title: "Build" }], events: { thr_haiku: events } });
  assert.deepEqual(report.series.costUsd.map((value) => value > 0), [false, true], "the whole turn lands on the day BB reported it");
  assert.ok(report.notes.some((note) => /BB's token totals/.test(note) && /long-context/.test(note) && /subagents/.test(note)), report.notes.join(" | "));
});

const { spendingFromInput } = await import("../src/spending.ts");

test("Claude Code transcripts read per call exactly as Burn reads them, and reconcile with Burn", () => {
  for (const entry of SESSIONS.threads) {
    const records = threadTranscriptRecords(entry.threadId, [sessionOf(entry)], forkOf(entry));
    assert.ok(records.every((record) => record.perCall === true));
    const [ours] = threadSpend(records);
    const burn = GOLDEN.threads.find((thread) => thread.threadId === entry.threadId);
    near(ours.costUsd, burn.costUsd, `${entry.threadId} transcript total`);
    for (const day of burn.utcDays) near(ours.days.find((item) => item.day === day.day).costUsd, day.costUsd, `${entry.threadId} ${day.day}`);
  }
});

test("a transcript keeps a message once, at its first time with its last usage, adds subagent calls, and skips other sessions' lines", () => {
  const line = (id, timestamp, output, sessionId = "sess-1") => JSON.stringify({ type: "assistant", sessionId, timestamp, message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: output } } });
  const main = [line("m1", "2026-12-02T10:00:00Z", 10), line("m1", "2026-12-02T10:00:05Z", 50), line("m2", "2026-12-02T10:01:00Z", 7), line("x1", "2026-12-02T10:02:00Z", 99, "sess-other"), "not json", ""].join("\n");
  const sub = [line("m2", "2026-12-02T10:01:30Z", 1000), line("s1", "2026-12-02T10:03:00Z", 3)].join("\n");
  const records = claudeTranscriptRecords("thr_t", "sess-1", [{ content: main, subagent: false }, { content: sub, subagent: true }]);
  assert.deepEqual(records.map((record) => [new Date(record.at).toISOString(), record.output]), [
    ["2026-12-02T10:00:00.000Z", 50],
    ["2026-12-02T10:01:00.000Z", 7],
    ["2026-12-02T10:03:00.000Z", 3],
  ]);
});

// ---------- the ledger route: the plugin's own SQLite store ----------

import Database from "better-sqlite3";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { STORE_MIGRATIONS, createStore } = await import("../src/store.ts");

/**
 * A Factory store on disk with Burn's threads, their session ids, fork sources
 * and BB's run totals. A fork's run total counts only its own calls, as BB's
 * does (thr_qrhwh6ufhv's run daf0bff737 total is exactly its 6 calls after the
 * fork, none of the 392 it copied). `omit` leaves threads out of the store.
 */
function ledgerDatabase(dir, { omit = [], only = null } = {}) {
  const path = join(dir, "data.db");
  const db = new Database(path);
  for (const migration of STORE_MIGRATIONS) db.exec(migration);
  const store = createStore(db);
  const entries = SESSIONS.threads.filter((entry) => !omit.includes(entry.threadId) && (only === null || only.includes(entry.threadId)));
  store.upsertThreads(
    entries.map((entry) => ({
      ...thread(entry.threadId),
      title: entry.threadId === SESSIONS.threads[0].threadId ? "Lead NM-3434" : `Build ${entry.threadId}`,
      parentId: entry.threadId === SESSIONS.threads[0].threadId ? null : SESSIONS.threads[0].threadId,
      providerId: "claude-code",
      sourceThreadId: entry.sourceThreadId ?? null,
      ...(entry.createdAt === undefined ? {} : { createdAt: Date.parse(entry.createdAt) }),
    })),
  );
  for (const entry of entries) {
    const since = entry.createdAt === undefined ? -Infinity : Date.parse(entry.createdAt);
    const own = entry.lines.filter((line) => line.forkedFrom === undefined && Date.parse(line.timestamp) >= since);
    const first = Date.parse(own[0].timestamp);
    const last = Date.parse(own.at(-1).timestamp);
    const sum = { input: 0, read: 0, write: 0, output: 0 };
    for (const line of own) {
      sum.input += line.message.usage.input_tokens;
      sum.read += line.message.usage.cache_read_input_tokens;
      sum.write += line.message.usage.cache_creation_input_tokens;
      sum.output += line.message.usage.output_tokens;
    }
    const raw = [
      { seq: 1, type: "client/turn/requested", createdAt: first - 1000, data: { initiator: "user", input: [{ type: "text", text: "go" }], execution: { model: own[0].message.model } } },
      { seq: 2, type: "thread/identity", createdAt: first - 900, scope: { kind: "thread" }, data: { providerThreadId: entry.sessionId } },
      scoped(3, last, claudeTotal(sum.read, sum.output, sum.write, sum.input), "run" + entry.sessionId.slice(-6) + "-t1", 3_600_000),
    ];
    const slim = raw.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean);
    store.appendEvents(entry.threadId, slim, { lastSeq: 3, readUpdatedAt: last });
  }
  db.close();
  return path;
}

function claudeProjects(dir) {
  const project = join(dir, "projects", "-fixture");
  mkdirSync(project, { recursive: true });
  for (const entry of SESSIONS.threads) {
    writeFileSync(join(project, `${entry.sessionId}.jsonl`), entry.lines.map((line) => JSON.stringify({ sessionId: entry.sessionId, ...line })).join("\n") + "\n");
  }
  return join(dir, "projects");
}

test("readLedger reads threads, session ids and token events from the plugin's store", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-ledger-"));
  try {
    const db = new Database(ledgerDatabase(dir), { readonly: true });
    const ledger = readLedger(db);
    db.close();
    assert.deepEqual(ledger.threads.map((entry) => entry.id).sort(), SESSIONS.threads.map((entry) => entry.threadId).sort());
    assert.deepEqual(ledger.threads.find((entry) => entry.id === "thr_burnaaaa01").sessionIds, ["sess-aaaa01"]);
    assert.deepEqual(ledger.events.thr_burnaaaa01.map((event) => event.type), ["request", "identity", "token-usage"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--db with --claude-projects prices the store's threads per call from their transcripts and matches Burn", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-ledger-"));
  try {
    const db = ledgerDatabase(dir);
    const projects = claudeProjects(dir);
    const args = ["--db", db, "--claude-projects", projects, "--since", "2026-12-01T00:00:00Z", "--until", "2026-12-04T00:00:00Z", "--merged-prs", "3"];
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const spending = JSON.parse(result.stdout);
    const burnTotal = GOLDEN.threads.reduce((sum, entry) => sum + entry.costUsd, 0);
    nearMoney(spending.totals.costUsd, burnTotal, "store + transcripts total");
    const burnByDay = new Map();
    for (const entry of GOLDEN.threads) for (const day of entry.utcDays) burnByDay.set(day.day, (burnByDay.get(day.day) ?? 0) + day.costUsd);
    spending.series.days.forEach((day, index) => nearMoney(spending.series.costUsd[index], burnByDay.get(day) ?? 0, `store ${day}`));
    assert.ok(spending.notes.some((note) => /6 threads priced per call from Claude Code transcripts/.test(note)), spending.notes.join(" | "));
    assert.deepEqual(spending.byStage.map((row) => [row.label, row.costUsd > 0]), [["Lead", true], ["Build", true], ["Review", false], ["Qualify and merge", false]]);

    // Without transcripts, the same store prices BB's run totals and says what that leaves out.
    const ledgerOnly = spawnSync(process.execPath, [SCRIPT, ...args.slice(0, 2), ...args.slice(4)], { encoding: "utf8" });
    assert.equal(ledgerOnly.status, 0, ledgerOnly.stderr);
    const fallback = JSON.parse(ledgerOnly.stdout);
    assert.equal(fallback.totals.tokens.processed, spending.totals.tokens.processed);
    assert.ok(fallback.notes.some((note) => /BB's token totals/.test(note)), fallback.notes.join(" | "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- review read 2 of PR #23: what a total counts, per provider; forks ----------
//
// Claude Code's total counts the main agent's calls since its provider run
// began (checked on thr_bghhsn944c). Codex's keeps growing across runs: Codex
// seeds every resume and every fork from the rollout's last token count
// (codex-rs core/src/session/mod.rs). These are thr_5uirmn2699's real run-end
// totals from its rollout 01a233bc..., whose last one BB still holds.

const { inputRecords, spendingFromInput: fromInput } = await import("../src/spending.ts");
const { forkedFromSessions } = await import("../src/transcripts.ts");

const CODEX_SESSION = "01a233bc-5d37-7432-89ec-946af962f63b";
const codexTotal = (input, cached, output, reasoning = 0) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: cached,
  cacheReadInputTokens: cached,
  cacheWriteInputTokens: 0,
  outputTokens: output,
  reasoningOutputTokens: reasoning,
});
const CODEX_RUNS = {
  r1: { at: "2026-12-01T22:37:34.576Z", turnId: "dac5daf961-t1", total: codexTotal(3_264_202, 3_078_016, 12_416, 3_536), last: codexTotal(182_549, 181_760, 2_156, 70) },
  r2: { at: "2026-12-02T00:11:04.874Z", turnId: "dafe1c17ae-t1", total: codexTotal(7_663_780, 7_187_584, 25_024, 8_302), last: codexTotal(287_016, 284_416, 2_053, 14) },
  r3: { at: "2026-12-02T02:46:31.824Z", turnId: "da61bf7d48-t2", total: codexTotal(16_525_352, 15_628_800, 42_363, 17_922), last: codexTotal(425_976, 424_448, 489, 0) },
};
const tokenEvent = (seq, at, { total, last, turnId, session = CODEX_SESSION }) => ({
  seq,
  type: "thread/tokenUsage/updated",
  createdAt: typeof at === "string" ? Date.parse(at) : at,
  scope: turnId === undefined ? { kind: "thread" } : { kind: "turn", turnId },
  data: { providerThreadId: session, tokenUsage: { total, ...(last === undefined ? {} : { last }), modelContextWindow: 475_000 } },
});
const turnStarted = (seq, at, turnId, parentToolCallId) => ({
  seq,
  type: "turn/started",
  createdAt: Date.parse(at),
  scope: { kind: "turn", turnId },
  data: { providerThreadId: CODEX_SESSION, ...(parentToolCallId === undefined ? {} : { parentToolCallId }) },
});
const codexRequest = (seq, at, model = "gpt-6.2-sol") => ({ seq, type: "client/turn/requested", createdAt: Date.parse(at) - 60_000, data: { initiator: "user", input: [{ type: "text", text: "go" }], execution: { model } } });
const processed = (records) => records.reduce((sum, record) => sum + record.uncachedInput + record.cachedInput + record.cacheWrite + record.output, 0);
const inputOf = (records) => records.reduce((sum, record) => sum + record.uncachedInput + record.cachedInput + record.cacheWrite, 0);
const WIDE = { since: "2026-11-01T00:00:00Z", until: "2026-12-31T00:00:00Z" };

test("the index keeps each token total's session, last call, and a native child turn's parent call", () => {
  const at = Date.parse(CODEX_RUNS.r3.at);
  const slim = slimEvent(tokenEvent(9, at, CODEX_RUNS.r3), { hasParent: false });
  assert.equal(slim.sessionId, CODEX_SESSION);
  assert.deepEqual(slim.last, { uncachedInput: 1_528, cachedInput: 424_448, cacheWrite: 0, output: 489 });
  assert.deepEqual(slimEvent(turnStarted(3, CODEX_RUNS.r1.at, "dac5daf961-t1"), { hasParent: false }), { seq: 3, at: Date.parse(CODEX_RUNS.r1.at), type: "turn-started" });
  assert.deepEqual(slimEvent(turnStarted(4, CODEX_RUNS.r1.at, "child0001-t1", "call_77"), { hasParent: false }), {
    seq: 4,
    at: Date.parse(CODEX_RUNS.r1.at),
    type: "turn-started",
    turnId: "child0001-t1",
    parentToolCallId: "call_77",
  });
});

test("Codex totals keep growing across provider runs, so the ledger counts 16.52M input, not 27.45M", () => {
  const events = [codexRequest(1, CODEX_RUNS.r1.at), tokenEvent(10, CODEX_RUNS.r1.at, CODEX_RUNS.r1), tokenEvent(20, CODEX_RUNS.r2.at, CODEX_RUNS.r2), tokenEvent(30, CODEX_RUNS.r3.at, CODEX_RUNS.r3)];
  const slim = events.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean);
  const records = ledgerRecords("thr_5uirmn2699", slim, { providerId: "codex" });
  assert.equal(inputOf(records), 16_525_352);
  assert.equal(processed(records), 16_567_715);
  // Through the script's input, with the provider named on the thread.
  const report = fromInput({ window: WIDE, mergedPrs: 1, threads: [{ id: "thr_5uirmn2699", parentId: null, title: "Build", providerId: "codex" }], events: { thr_5uirmn2699: events } });
  assert.equal(report.totals.tokens.processed, 16_567_715);
  assert.equal(report.totals.tokens.uncachedInput + report.totals.tokens.cachedInput, 16_525_352);
  // A thread whose provider is not known never counts a growing total twice either.
  const unnamed = fromInput({ window: WIDE, threads: [{ id: "thr_5uirmn2699", parentId: null, title: "Build" }], events: { thr_5uirmn2699: events } });
  assert.equal(unnamed.totals.tokens.processed, 16_567_715);
});

test("a Codex native child's counter, under the parent's session id, is kept apart from the parent's", () => {
  const child = { at: "2026-12-01T23:00:00.000Z", turnId: "child0001-t1", total: codexTotal(60_000, 50_000, 800), last: codexTotal(60_000, 50_000, 800) };
  const events = [
    codexRequest(1, CODEX_RUNS.r1.at),
    turnStarted(2, "2026-12-01T22:31:52.668Z", "dac5daf961-t1"),
    tokenEvent(10, CODEX_RUNS.r1.at, CODEX_RUNS.r1),
    turnStarted(11, "2026-12-01T22:59:00.000Z", "child0001-t1", "call_77"),
    tokenEvent(12, child.at, child),
    tokenEvent(20, CODEX_RUNS.r2.at, CODEX_RUNS.r2),
  ];
  const slim = events.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean);
  assert.equal(processed(ledgerRecords("thr_cx", slim, { providerId: "codex" })), 7_688_804 + 60_800);
});

test("Codex tokens take Burn's Codex list prices, and a single call above 272k takes the long-context tier", () => {
  assert.deepEqual(BURN_PRICES["gpt-6.1-sol"], { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }] });
  const first = codexTotal(300_000, 280_000, 1_000);
  const events = [
    codexRequest(1, "2026-12-02T10:00:00.000Z", "gpt-6.1-sol"),
    tokenEvent(2, "2026-12-02T10:00:00.000Z", { turnId: "runcodex01-t1", total: first, last: first }),
    // Several calls later: their sum is not one call, so it takes the base rates.
    tokenEvent(3, "2026-12-02T10:30:00.000Z", { turnId: "runcodex01-t2", total: codexTotal(900_000, 850_000, 3_000), last: codexTotal(310_000, 300_000, 900) }),
  ];
  const slim = events.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean);
  const records = ledgerRecords("thr_cxprice", slim, { providerId: "codex" });
  assert.deepEqual(records.map((record) => record.perCall === true), [true, false]);
  near(recordCost(records[0]).costUsd, (20_000 * 4 + 280_000 * 0.2 + 1_000 * 15) / 1e6, "single call at the tier");
  near(recordCost(records[1]).costUsd, (30_000 * 2 + 570_000 * 0.1 + 2_000 * 10) / 1e6, "several calls at base rates");
});

test("a fork's copied calls are not counted again, on either thread or day, and forks reconcile with Burn", () => {
  const ids = (threadId) => {
    const entry = SESSIONS.threads.find((item) => item.threadId === threadId);
    return threadTranscriptRecords(threadId, [sessionOf(entry)], forkOf(entry)).map((record) => [new Date(record.at).toISOString().slice(11, 16), record.model]);
  };
  assert.deepEqual(ids("thr_burnpar04"), [["09:00", "claude-opus-5-5"], ["23:50", "claude-opus-5-5"], ["00:10", "claude-opus-5-5"], ["00:25", "claude-opus-5-5"]]);
  // The copies go, the one finishing after the fork included, and so does a line dated before the fork.
  assert.deepEqual(ids("thr_burnfrk05"), [["01:00", "claude-sonnet-5-5"], ["02:00", "claude-haiku-5-5"]]);
  // A fork of a fork: its source's transcript holds the grandparent's copies too.
  assert.deepEqual(ids("thr_burnfrk06"), [["04:00", "claude-opus-5-5"]]);
  const spend = threadSpend(transcriptRecords());
  for (const threadId of ["thr_burnpar04", "thr_burnfrk05", "thr_burnfrk06"]) {
    const burn = GOLDEN.threads.find((entry) => entry.threadId === threadId);
    const ours = spend.find((entry) => entry.threadId === threadId);
    near(ours.costUsd, burn.costUsd, `${threadId} total`);
    assert.deepEqual(ours.days.map((day) => [day.day, Number(day.costUsd.toFixed(9))]), burn.utcDays.map((day) => [day.day, Number(day.costUsd.toFixed(9))]));
  }
  // The transcript names the session each copied line came from.
  assert.deepEqual(forkedFromSessions([sessionOf(SESSIONS.threads.find((entry) => entry.threadId === "thr_burnfrk06"))]), ["sess-frk005"]);
});

test("--db finds a fork's source through BB's sourceThreadId, or the transcript's forkedFrom when the source is not in the store", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-ledger-"));
  try {
    const projects = claudeProjects(dir);
    const burn = (threadId) => GOLDEN.threads.find((entry) => entry.threadId === threadId).costUsd;
    const byThread = (db) => {
      const result = spawnSync(process.execPath, [SCRIPT, "--db", db, "--claude-projects", projects, "--by-thread"], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return new Map(JSON.parse(result.stdout).threads.map((entry) => [entry.threadId, entry.costUsd]));
    };
    // The source thread is not in the store, so only the transcript names it.
    mkdirSync(join(dir, "a"));
    const noParent = byThread(ledgerDatabase(join(dir, "a"), { omit: ["thr_burnpar04"] }));
    near(noParent.get("thr_burnfrk05"), burn("thr_burnfrk05"), "fork without its source in the store");
    mkdirSync(join(dir, "b"));
    const noMiddle = byThread(ledgerDatabase(join(dir, "b"), { omit: ["thr_burnpar04", "thr_burnfrk05"] }));
    near(noMiddle.get("thr_burnfrk06"), burn("thr_burnfrk06"), "fork of a fork without its sources in the store");
    // A window that starts after the source's last call still counts each fork's own calls once.
    mkdirSync(join(dir, "c"));
    const family = ledgerDatabase(join(dir, "c"), { only: ["thr_burnpar04", "thr_burnfrk05", "thr_burnfrk06"] });
    const late = spawnSync(process.execPath, [SCRIPT, "--db", family, "--claude-projects", projects, "--since", "2026-12-03T00:30:00Z", "--until", "2026-12-04T00:00:00Z"], { encoding: "utf8" });
    assert.equal(late.status, 0, late.stderr);
    nearMoney(JSON.parse(late.stdout).totals.costUsd, burn("thr_burnfrk05") + burn("thr_burnfrk06"), "forks in a window without their source");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--db reads each thread's provider from the store: a Codex thread's growing totals count once", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-ledger-"));
  try {
    const path = join(dir, "data.db");
    const db = new Database(path);
    for (const migration of STORE_MIGRATIONS) db.exec(migration);
    const store = createStore(db);
    store.upsertThreads([{ ...thread("thr_5uirmn2699"), providerId: "codex", title: "Build NM-1" }]);
    const raw = [codexRequest(1, CODEX_RUNS.r1.at), tokenEvent(10, CODEX_RUNS.r1.at, CODEX_RUNS.r1), tokenEvent(20, CODEX_RUNS.r2.at, CODEX_RUNS.r2), tokenEvent(30, CODEX_RUNS.r3.at, CODEX_RUNS.r3)];
    store.appendEvents("thr_5uirmn2699", raw.map((event) => slimEvent(event, { hasParent: false })).filter(Boolean), { lastSeq: 30, readUpdatedAt: Date.parse(CODEX_RUNS.r3.at) });
    db.close();
    const reader = new Database(path, { readonly: true });
    assert.equal(readLedger(reader).threads[0].providerId, "codex");
    reader.close();
    const result = spawnSync(process.execPath, [SCRIPT, "--db", path, "--since", "2026-12-01T00:00:00Z", "--until", "2026-12-04T00:00:00Z"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).totals.tokens.processed, 16_567_715);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on BB's totals, a Claude Code fork counts only its own calls: its runs never held the copied ones", () => {
  // thr_qrhwh6ufhv, forked from thr_arfjaqadce: BB's total for its run daf0bff737 is exactly its 6 calls after the fork.
  const forkedAt = 1_796_253_802_748;
  const threads = [
    { id: "thr_arfjaqadce", parentId: null, title: "Lead", providerId: "claude-code", createdAt: forkedAt - 86_400_000 },
    { id: "thr_qrhwh6ufhv", parentId: null, title: "Lead", providerId: "claude-code", createdAt: forkedAt, sourceThreadId: "thr_arfjaqadce" },
  ];
  const events = {
    thr_arfjaqadce: [codexRequest(1, new Date(forkedAt - 3_600_000).toISOString(), "claude-opus-5-5"), { ...scoped(2, forkedAt - 3_000_000, claudeTotal(95_000_000, 300_000, 900_000, 400), "da1b2c3d4e-t9"), data: { providerThreadId: "e5a620cd-1ac9-4623-89f9-385b26927a13", tokenUsage: { total: claudeTotal(95_000_000, 300_000, 900_000, 400) } } }],
    thr_qrhwh6ufhv: [codexRequest(1, new Date(forkedAt + 60_000).toISOString(), "claude-opus-5-5"), { ...scoped(2, 1_796_254_710_233, claudeTotal(2_071_862, 8_670, 30_365, 12), "daf0bff737-t4"), data: { providerThreadId: "6cc36e4d-cec6-4789-925a-705eb91703c0", tokenUsage: { total: claudeTotal(2_071_862, 8_670, 30_365, 12) } } }],
  };
  const records = inputRecords({ window: WIDE, threads, events });
  assert.equal(processed(records.filter((record) => record.threadId === "thr_qrhwh6ufhv")), 2_110_909);
});

test("on BB's totals, a Codex fork starts from its source's total, so only what it adds counts, through forks of forks and windows", () => {
  const call = (input, cached, output) => codexTotal(input, cached, output);
  const plus = (a, b) => codexTotal(a.inputTokens + b.inputTokens, a.cachedInputTokens + b.cachedInputTokens, a.outputTokens + b.outputTokens);
  const forkCall = call(300_000, 290_000, 1_500);
  const forkTotal = plus(CODEX_RUNS.r2.total, forkCall);
  const grandCall = call(100_000, 90_000, 700);
  const threads = [
    { id: "thr_cxsource", parentId: null, title: "Build", providerId: "codex", createdAt: Date.parse("2026-12-01T22:00:00Z") },
    { id: "thr_cxfork01", parentId: null, title: "Build", providerId: "codex", createdAt: Date.parse("2026-12-02T01:00:00Z"), sourceThreadId: "thr_cxsource" },
    { id: "thr_cxfork02", parentId: null, title: "Build", providerId: "codex", createdAt: Date.parse("2026-12-02T02:00:00Z"), sourceThreadId: "thr_cxfork01" },
  ];
  const events = {
    thr_cxsource: [codexRequest(1, CODEX_RUNS.r1.at), tokenEvent(10, CODEX_RUNS.r1.at, CODEX_RUNS.r1), tokenEvent(20, CODEX_RUNS.r2.at, CODEX_RUNS.r2)],
    thr_cxfork01: [codexRequest(1, "2026-12-02T01:30:00Z"), tokenEvent(5, "2026-12-02T01:30:00Z", { turnId: "dbf0000001-t1", total: forkTotal, last: forkCall, session: "sess-codex-fork-1" })],
    thr_cxfork02: [codexRequest(1, "2026-12-02T02:30:00Z"), tokenEvent(5, "2026-12-02T02:30:00Z", { turnId: "dbf0000002-t1", total: plus(forkTotal, grandCall), last: grandCall, session: "sess-codex-fork-2" })],
  };
  const records = inputRecords({ window: WIDE, threads, events });
  const of = (threadId) => processed(records.filter((record) => record.threadId === threadId));
  assert.deepEqual([of("thr_cxsource"), of("thr_cxfork01"), of("thr_cxfork02")], [7_688_804, 301_500, 100_700]);
  // A window that starts after the source's last total.
  const late = fromInput({ window: { since: "2026-12-02T01:00:00Z", until: "2026-12-03T00:00:00Z" }, threads, events });
  assert.equal(late.totals.tokens.processed, 301_500 + 100_700);
  // Without the source's totals, the fork's first total counts whole, and the notes say so.
  const alone = fromInput({ window: WIDE, threads: [threads[1]], events: { thr_cxfork01: events.thr_cxfork01 } });
  assert.equal(alone.totals.tokens.processed, forkTotal.totalTokens);
  assert.ok(alone.notes.some((note) => /fork/.test(note) && /source/.test(note)), alone.notes.join(" | "));
});

// ---------- NM-3873: the Spending tab reads the store itself, on the BB server host ----------

const { isServerHost, storeSpendingInput } = await import("../src/spending-store.ts");

test("only the machine whose BB daemon talks to a server on loopback holds the store", () => {
  assert.equal(isServerHost({ hostId: "host_mini", serverUrl: "http://127.0.0.1:38886" }), true);
  assert.equal(isServerHost({ serverUrl: "http://localhost:38886" }), true);
  assert.equal(isServerHost({ serverUrl: "http://[::1]:38886" }), true);
  assert.equal(isServerHost({ serverUrl: "https://peter.getbb.app" }), false);
  assert.equal(isServerHost({ serverUrl: "not a url" }), false);
  assert.equal(isServerHost(null), false);
  assert.equal(isServerHost({}), false);
});

test("the store's spending for one project prices only that project's threads, with the transcripts found", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-ledger-"));
  try {
    const db = new Database(ledgerDatabase(dir), { readonly: true });
    const ledger = readLedger(db);
    db.close();
    const window = { since: "2026-12-01T00:00:00.000Z", until: "2026-12-04T00:00:00.000Z" };
    const all = fromInput(await storeSpendingInput(ledger, { ...window, projectId: "proj_npi", mergedPrs: 3, claudeProjects: claudeProjects(dir) }));
    nearMoney(all.totals.costUsd, GOLDEN.threads.reduce((sum, entry) => sum + entry.costUsd, 0), "the project's threads, per call");
    assert.equal(all.mergedPrs, 3);
    const other = fromInput(await storeSpendingInput(ledger, { ...window, projectId: "proj_other", mergedPrs: 3, claudeProjects: null }));
    assert.equal(other.totals.tokens.processed, 0, "another project's threads are not this project's spend");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a thread with no activity in the range is never read: its transcript is not opened", async () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-ledger-"));
  try {
    const db = new Database(ledgerDatabase(dir), { readonly: true });
    const ledger = readLedger(db);
    db.close();
    const projects = claudeProjects(dir);
    // thr_burncccc03 ran 12:00 to 12:30 on Dec 2; its transcript can no longer be opened.
    const quiet = SESSIONS.threads.find((entry) => entry.threadId === "thr_burncccc03");
    const locked = join(projects, "-fixture", `${quiet.sessionId}.jsonl`);
    chmodSync(locked, 0o000);
    try {
      const after = { since: "2026-12-02T13:00:00.000Z", until: "2026-12-02T13:30:00.000Z" };
      const input = await storeSpendingInput(ledger, { ...after, projectId: "proj_npi", mergedPrs: null, claudeProjects: projects });
      assert.ok(!("thr_burncccc03" in input.transcripts), "a thread that ended before the range is not priced from its transcript");
      assert.ok(!("thr_burncccc03" in input.events), "nor priced from BB's totals");
      assert.ok("thr_burnaaaa01" in input.transcripts, "a thread active across the range is read");
      assert.ok(!("thr_burnfrk05" in input.transcripts) && !("thr_burnfrk05" in input.events), "a thread created after the range is not read either");
      const during = { since: "2026-12-02T12:00:00.000Z", until: "2026-12-02T13:00:00.000Z" };
      await assert.rejects(storeSpendingInput(ledger, { ...during, projectId: "proj_npi", mergedPrs: null, claudeProjects: projects }), /EACCES/, "inside its range the same transcript is read");
    } finally {
      chmodSync(locked, 0o644);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A store ledger of Codex threads: facts plus slim events, as readLedger returns them. */
function codexLedger(entries) {
  return {
    threads: entries.map(({ events: _events, ...facts }) => ({ parentId: null, projectId: "proj_npi", providerId: "codex", sourceThreadId: null, taskKey: null, sessionIds: [], ...facts })),
    events: Object.fromEntries(entries.map((entry) => [entry.id, entry.events.map((event) => slimEvent(event, { hasParent: entry.parentId != null })).filter(Boolean)])),
  };
}
const LAST_DAY = { since: "2026-12-14T00:00:00.000Z", until: "2026-12-15T00:00:00.000Z" };

test("a Codex fork active in the range starts from its source's total, even when the source was last active days before", async () => {
  const sourceTotal = codexTotal(9_999_000, 0, 1_000);
  const forkCall = codexTotal(900, 0, 100);
  const ledger = codexLedger([
    { id: "thr_cxold01", title: "Build", createdAt: Date.parse("2026-12-11T09:00:00Z"), events: [codexRequest(1, "2026-12-11T10:00:00Z"), tokenEvent(2, "2026-12-11T10:00:00Z", { turnId: "dold000001-t1", total: sourceTotal, last: sourceTotal })] },
    {
      id: "thr_cxnew01",
      title: "Build",
      createdAt: Date.parse("2026-12-14T09:00:00Z"),
      sourceThreadId: "thr_cxold01",
      events: [codexRequest(1, "2026-12-14T10:00:00Z"), tokenEvent(2, "2026-12-14T10:00:00Z", { turnId: "dnew000001-t1", total: codexTotal(9_999_900, 0, 1_100), last: forkCall, session: "sess-codex-new" })],
    },
  ]);
  const spending = fromInput(await storeSpendingInput(ledger, { ...LAST_DAY, projectId: "proj_npi", mergedPrs: null, claudeProjects: null }));
  assert.equal(spending.totals.tokens.processed, 1_000, "only what the fork added in the range");
  assert.ok(!spending.notes.some((note) => /fork/.test(note)), spending.notes.join(" | "));
  assert.ok(spending.notes.some((note) => /^1 thread priced from BB's token totals/.test(note)), "the source carries no spend, so it is not counted as priced");
});

test("a thread active in the range keeps the stage and epic its run gives it, when its lead was last active days before", async () => {
  const call = codexTotal(900, 0, 100);
  const ledger = codexLedger([
    { id: "thr_cxlead01", title: "Lead NM-9001", taskKey: "NM-9001", createdAt: Date.parse("2026-12-10T09:00:00Z"), events: [codexRequest(1, "2026-12-10T10:00:00Z")] },
    { id: "thr_cxbuild1", parentId: "thr_cxlead01", title: "Build", createdAt: Date.parse("2026-12-14T09:00:00Z"), events: [codexRequest(1, "2026-12-14T10:00:00Z"), tokenEvent(2, "2026-12-14T10:00:00Z", { turnId: "dbld000001-t1", total: call, last: call, session: "sess-codex-build" })] },
  ]);
  const spending = fromInput(await storeSpendingInput(ledger, { ...LAST_DAY, projectId: "proj_npi", mergedPrs: null, claudeProjects: null, epics: { "NM-9001": "Epic FV" } }));
  assert.deepEqual(spending.byStage.filter((row) => row.tokens > 0).map((row) => row.label), ["Build"]);
  assert.deepEqual(spending.byEpic.map((row) => row.label), ["Epic FV"]);
});
