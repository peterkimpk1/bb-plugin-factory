#!/usr/bin/env node
// Prints one scorer: the pull requests merged in the window that were later reverted.
// Same input as scripts/scorers.mjs.
//
//   node scripts/scorers/reverted-prs.mjs --input facts.json
import { runScorers } from "../scorers.mjs";

await runScorers("reverted-prs");
