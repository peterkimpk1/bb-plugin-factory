#!/usr/bin/env node
// Prints the metrics document's spending section for a Factory ledger: cost,
// cache savings and tokens over the window, by day, seat, stage, model and
// epic, and cost per merged pull request. Costs are Burn's list prices, so
// they reconcile with Burn for the same threads and days. Runs no agent turn.
//
//   node scripts/factory-spending.mjs --input ledger.json
//   bb thread log thr_... --json | ... | node scripts/factory-spending.mjs
//
// The input is one JSON document (see SpendingCommandInput in
// src/spending.ts): a window, the merged pull request count, and token usage
// as records or as each thread's events. --by-thread prints spend per thread
// and UTC day instead, the shape Burn reports.
import { parseArgs } from "node:util";
import { main, readInput } from "./lib/cli.mjs";

const { values } = parseArgs({ options: { input: { type: "string" }, "by-thread": { type: "boolean", default: false } } });
await main("Factory spending", async () => {
  const { inputRecords, spendingFromInput, threadSpend } = await import("../src/spending.ts");
  const input = readInput(values.input);
  if (!values["by-thread"]) return spendingFromInput(input);
  const prices = input.prices === undefined ? undefined : { ...(await import("../src/pricing.ts")).BURN_PRICES, ...input.prices };
  return { threads: threadSpend(inputRecords(input), prices) };
});
