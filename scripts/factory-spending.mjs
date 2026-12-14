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
// Claude Code threads whose transcripts are found are priced per call, as
// Burn prices them, so they reconcile with Burn for the same days; a fork
// leaves out what it copied from its source, as in Burn. Every other thread
// is priced from BB's token totals, read the way its provider counts them,
// with limits the notes state. Without --claude-projects only BB's totals
// are used. --project keeps one BB project's threads. --epics names a JSON
// file mapping task keys to epics. The Dashboard reads the same section
// itself, through the host worker (src/spending-store.ts).
//
// From a JSON document instead (see SpendingCommandInput in src/spending.ts):
//
//   node scripts/factory-spending.mjs --input ledger.json
//
// --by-thread prints spend per thread and UTC day, the shape Burn reports.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { main, readInput } from "./lib/cli.mjs";
import { readStore, windowBound } from "./lib/sources.mjs";

const { values } = parseArgs({
  options: {
    input: { type: "string" },
    db: { type: "string" },
    "claude-projects": { type: "string" },
    project: { type: "string" },
    since: { type: "string" },
    until: { type: "string" },
    "merged-prs": { type: "string" },
    epics: { type: "string" },
    "by-thread": { type: "boolean", default: false },
  },
});

async function storeInput() {
  const { readLedger } = await import("../src/ledger.ts");
  const { storeSpendingInput } = await import("../src/spending-store.ts");
  const ledger = await readStore(values.db, readLedger);
  const now = Date.now();
  const merged = values["merged-prs"] === undefined ? null : Number(values["merged-prs"]);
  if (merged !== null && !(Number.isInteger(merged) && merged >= 0)) throw new Error("--merged-prs must be a whole number.");
  return storeSpendingInput(ledger, {
    // --by-thread prices every record, as Burn does, so without --since it reads every thread in the store.
    since: values.since === undefined && values["by-thread"] ? new Date(0).toISOString() : windowBound(values.since ?? "7d", now),
    until: values.until === undefined ? new Date(now).toISOString() : windowBound(values.until, now),
    mergedPrs: merged,
    projectId: values.project ?? null,
    claudeProjects: values["claude-projects"] ?? null,
    epics: values.epics === undefined ? {} : JSON.parse(readFileSync(values.epics, "utf8")),
  });
}

await main("Factory spending", async () => {
  const { inputRecords, spendingFromInput, threadSpend } = await import("../src/spending.ts");
  const input = values.db === undefined ? readInput(values.input) : await storeInput();
  if (!values["by-thread"]) return spendingFromInput(input);
  const prices = input.prices === undefined ? undefined : { ...(await import("../src/pricing.ts")).BURN_PRICES, ...input.prices };
  return { threads: threadSpend(inputRecords(input), prices) };
});
