#!/usr/bin/env node
// Prints one scorer: the share of verified runs or pull requests whose every requirement passed before it ever failed.
// Same input as scripts/scorers.mjs.
//
//   node scripts/scorers/first-pass-verification.mjs --input facts.json
import { runScorers } from "../scorers.mjs";

await runScorers("first-pass-verification");
