#!/usr/bin/env node
// Writes tests/fixtures/burn-golden.json: what Burn itself reports for the
// transcript lines in tests/fixtures/burn-sessions.json. It runs Burn's own
// host entry (the installed plugin's host.mjs) on a temporary Claude projects
// directory, so the reconciliation test compares Factory's spending with
// Burn's real numbers, not with a copy of its formula. Run it again when Burn
// changes its prices or the fixture changes:
//
//   node scripts/burn-golden.mjs --burn ~/.bb/plugin-host-artifacts/burn/<hash>/host.mjs
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { burn: { type: "string" }, out: { type: "string", default: "tests/fixtures/burn-golden.json" } } });
if (values.burn === undefined) {
  process.stderr.write("Usage: node scripts/burn-golden.mjs --burn <path to Burn's host.mjs>\n");
  process.exit(2);
}
const sessions = JSON.parse(readFileSync(new URL("../tests/fixtures/burn-sessions.json", import.meta.url), "utf8"));
const root = mkdtempSync(join(tmpdir(), "burn-golden-"));
try {
  const projects = join(root, "projects", "-fixture");
  mkdirSync(projects, { recursive: true });
  for (const thread of sessions.threads) {
    const lines = thread.lines.map((line) => JSON.stringify({ sessionId: thread.sessionId, ...line }));
    writeFileSync(join(projects, `${thread.sessionId}.jsonl`), `${lines.join("\n")}\n`);
  }
  const { createHostEntry } = await import(pathToFileURL(values.burn).href);
  const entry = createHostEntry({ dir: join(root, "pi"), claudeDir: join(root, "projects") });
  const { reports } = await entry.handlers.reports(
    {
      harness: "claude",
      timeZone: "UTC",
      // A fork is asked for the way Burn's server asks (extensions/bb/sources.ts):
      // its source thread's session ids, and its own creation time as `since`.
      threads: sessions.threads.map((thread) => {
        const source = sessions.threads.find((entry) => entry.threadId === thread.sourceThreadId);
        return {
          threadId: thread.threadId,
          sessionIds: [thread.sessionId],
          ...(source === undefined ? {} : { since: Date.parse(thread.createdAt), parentSessionIds: [source.sessionId] }),
        };
      }),
    },
    { signal: new AbortController().signal },
  );
  const golden = {
    about: "Burn's own reports for tests/fixtures/burn-sessions.json, written by scripts/burn-golden.mjs. Do not edit by hand.",
    burnHostSha256: createHash("sha256").update(readFileSync(values.burn)).digest("hex"),
    threads: reports.map(({ threadId, report }) => ({
      threadId,
      costUsd: report.cost.total,
      tokens: report.tokens,
      utcDays: report.utcDays.map((day) => ({ day: day.day, costUsd: day.cost, tokens: day.tokens })),
      byModel: report.byModel.map((row) => ({ key: row.key, costUsd: row.cost, tokens: row.tokens })),
    })),
  };
  writeFileSync(values.out, `${JSON.stringify(golden, null, 2)}\n`);
  process.stdout.write(`Wrote ${values.out} from Burn ${golden.burnHostSha256.slice(0, 12)}\n`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
