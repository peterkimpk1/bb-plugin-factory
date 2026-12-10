#!/usr/bin/env node
// Prints the metrics document's spending section: cost, cache savings and
// tokens over the window, by day, seat, stage, model and epic, and cost per
// merged pull request, at Burn's list prices. Runs no agent turn and writes
// nothing.
//
// From the Factory plugin's own store, on the BB server host:
//
//   node scripts/factory-spending.mjs --db ~/.bb/plugins/factory-views/data.db \
//     --claude-projects ~/.claude/projects --since 7d --merged-prs 53
//
// Threads whose Claude Code transcripts are found are priced per call, as
// Burn prices them, so they reconcile with Burn for the same days. Every
// other thread is priced from BB's token totals, which the notes say leave
// out subagents and long-context tiers. Without --claude-projects only BB's
// totals are used. --epics names a JSON file mapping task keys to epics.
//
// From a JSON document instead (see SpendingCommandInput in src/spending.ts):
//
//   node scripts/factory-spending.mjs --input ledger.json
//
// --by-thread prints spend per thread and UTC day, the shape Burn reports.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { main, readInput } from "./lib/cli.mjs";
import { readStore, sessionFiles, windowBound } from "./lib/sources.mjs";

const { values } = parseArgs({
  options: {
    input: { type: "string" },
    db: { type: "string" },
    "claude-projects": { type: "string" },
    since: { type: "string" },
    until: { type: "string" },
    "merged-prs": { type: "string" },
    epics: { type: "string" },
    "by-thread": { type: "boolean", default: false },
  },
});

async function storeInput() {
  const { readLedger } = await import("../src/ledger.ts");
  const { claudeTranscriptRecords } = await import("../src/transcripts.ts");
  const ledger = await readStore(values.db, readLedger);
  const epics = values.epics === undefined ? {} : JSON.parse(readFileSync(values.epics, "utf8"));
  const now = Date.now();
  const transcripts = {};
  const notes = [];
  if (values["claude-projects"] !== undefined) {
    let missing = 0;
    for (const thread of ledger.threads) {
      if (thread.sessionIds.length === 0) continue;
      const found = thread.sessionIds.map((sessionId) => ({ sessionId, files: sessionFiles(values["claude-projects"], sessionId) }));
      if (found.some((entry) => entry.files === null)) {
        if (thread.providerId === "claude-code") missing += 1;
        continue;
      }
      transcripts[thread.id] = found.flatMap((entry) => claudeTranscriptRecords(thread.id, entry.sessionId, entry.files));
    }
    if (missing > 0) notes.push(`${missing} Claude Code ${missing === 1 ? "thread has" : "threads have"} no transcript on this machine.`);
  }
  const merged = values["merged-prs"] === undefined ? null : Number(values["merged-prs"]);
  if (merged !== null && !(Number.isInteger(merged) && merged >= 0)) throw new Error("--merged-prs must be a whole number.");
  return {
    window: { since: windowBound(values.since ?? "7d", now), until: values.until === undefined ? new Date(now).toISOString() : windowBound(values.until, now) },
    mergedPrs: merged,
    threads: ledger.threads.map((thread) => ({ ...thread, epic: thread.taskKey === null ? null : (epics[thread.taskKey] ?? null) })),
    events: ledger.events,
    transcripts,
    notes,
  };
}

await main("Factory spending", async () => {
  const { inputRecords, spendingFromInput, threadSpend } = await import("../src/spending.ts");
  const input = values.db === undefined ? readInput(values.input) : await storeInput();
  if (!values["by-thread"]) return spendingFromInput(input);
  const prices = input.prices === undefined ? undefined : { ...(await import("../src/pricing.ts")).BURN_PRICES, ...input.prices };
  return { threads: threadSpend(inputRecords(input), prices) };
});
