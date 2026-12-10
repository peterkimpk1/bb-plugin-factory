#!/usr/bin/env node
// Prints the metrics document's scorers section: first-pass verification
// rate, review rounds to acceptance and reverted pull requests. Runs no agent
// turn and writes nothing.
//
//   node scripts/scorers.mjs --input facts.json
//   node scripts/scorers.mjs --input facts.json --scorer reverted-prs
//
// The input is one JSON document (see ScorersInput in src/scorers.ts): a
// window and the verification attempts, review verdicts, pull requests and
// commits to score. --scorer prints one scorer's object instead of all three.
import { parseArgs } from "node:util";
import { main, readInput } from "./lib/cli.mjs";

export async function runScorers(fixed) {
  const { values } = parseArgs({ options: { input: { type: "string" }, scorer: { type: "string", default: fixed ?? "all" } } });
  await main("Factory scorers", async () => {
    const { SCORERS, scorersReport } = await import("../src/scorers.ts");
    const name = values.scorer;
    if (name !== "all" && !Object.hasOwn(SCORERS, name)) {
      throw new Error(`No scorer named ${name}. Use one of: ${Object.keys(SCORERS).join(", ")}, or all.`);
    }
    const report = scorersReport(readInput(values.input));
    return name === "all" ? report : report[SCORERS[name]];
  });
}

if (import.meta.main) await runScorers();
