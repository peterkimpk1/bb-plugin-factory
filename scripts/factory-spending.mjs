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
// are used. --epics names a JSON file mapping task keys to epics.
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

// Burn reads at most 32 session ids per thread, the thread id among them, and
// the latest 32 of a fork's source (extensions/bb/sources.ts).
const SESSIONS_MAX = 32;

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

/** A Claude Code thread's records from its transcripts, as Burn reads them, or null when none is found. */
function threadTranscripts(thread, ledger, projects, transcripts) {
  const own = [...new Set([...thread.sessionIds, thread.id])].slice(-SESSIONS_MAX).filter((id) => !id.startsWith("thr_"));
  const sessions = own.flatMap((sessionId) => {
    const files = sessionFiles(projects, sessionId);
    return files === null ? [] : [{ sessionId, files }];
  });
  if (sessions.length === 0) return null;
  // A fork's source: BB's sourceThreadId, and the sessions its copied lines name.
  const source = ledger.threads.find((entry) => entry.id === thread.sourceThreadId);
  const named = transcripts.forkedFromSessions(sessions);
  const isFork = thread.sourceThreadId !== null || named.length > 0;
  const parentIds = [...new Set([...(source?.sessionIds ?? []).slice(-SESSIONS_MAX), ...named])];
  const parents = parentIds.flatMap((sessionId) => {
    const files = sessionFiles(projects, sessionId);
    return files === null ? [] : [{ sessionId, files }];
  });
  const fork = isFork ? { parents, since: thread.createdAt } : null;
  return { records: transcripts.threadTranscriptRecords(thread.id, sessions, fork), partial: sessions.length < own.length };
}

async function storeInput() {
  const { readLedger } = await import("../src/ledger.ts");
  const transcriptReader = await import("../src/transcripts.ts");
  const ledger = await readStore(values.db, readLedger);
  const epics = values.epics === undefined ? {} : JSON.parse(readFileSync(values.epics, "utf8"));
  const now = Date.now();
  const transcripts = {};
  const notes = [];
  if (values["claude-projects"] !== undefined) {
    let missing = 0;
    let partial = 0;
    for (const thread of ledger.threads) {
      if (thread.providerId !== "claude-code" || thread.sessionIds.length === 0) continue;
      const found = threadTranscripts(thread, ledger, values["claude-projects"], transcriptReader);
      if (found === null) {
        missing += 1;
        continue;
      }
      if (found.partial) partial += 1;
      transcripts[thread.id] = found.records;
    }
    if (missing > 0) notes.push(`${missing} Claude Code ${missing === 1 ? "thread has" : "threads have"} no transcript on this machine.`);
    if (partial > 0) notes.push(`${partial} Claude Code ${partial === 1 ? "thread has a session" : "threads have sessions"} with no transcript on this machine; as in Burn, only the sessions found count.`);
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
