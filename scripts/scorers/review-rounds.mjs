#!/usr/bin/env node
// Prints one scorer: the median and p75 rounds of review until acceptance, over accepted units.
// Same input as scripts/scorers.mjs.
//
//   node scripts/scorers/review-rounds.mjs --input facts.json
import { runScorers } from "../scorers.mjs";

await runScorers("review-rounds");
