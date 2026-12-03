// Verification rows: one JSON line per command from the project's verification
// command (npi-manager: `node scripts/dev/verification-metrics.mjs --since 14d`).
// The worktree name carries the thread id, which ties a row to its run.
import { z } from "zod";
import { threadIdIn } from "./runs";
import type { VerificationRow } from "./model";

const rowSchema = z.object({
  sessionId: z.string(),
  sessionStatus: z.string().catch("unknown"),
  superseded: z.boolean().catch(false),
  worktree: z.string().catch(""),
  headSha: z.string().catch(""),
  host: z.object({ label: z.string().nullish() }).nullish().catch(null),
  commandId: z.string(),
  requirement: z.string().catch("unknown"),
  script: z.string().catch(""),
  startedAt: z.string(),
  finishedAt: z.string().nullish().catch(null),
  status: z.string().catch("unknown"),
  leaseWaitMs: z.number().nullish().catch(null),
});

/** Reads JSON lines; a line that isn't a row is skipped, and a summary line on stderr never arrives here. */
export function parseVerificationRows(stdout: string): { rows: VerificationRow[]; skipped: number } {
  const rows: VerificationRow[] = [];
  let skipped = 0;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      skipped += 1;
      continue;
    }
    const parsed = rowSchema.safeParse(json);
    const startedAt = parsed.success ? Date.parse(parsed.data.startedAt) : Number.NaN;
    if (!parsed.success || !Number.isFinite(startedAt)) {
      skipped += 1;
      continue;
    }
    const row = parsed.data;
    const finishedAt = row.finishedAt == null ? null : Date.parse(row.finishedAt);
    rows.push({
      commandId: row.commandId,
      sessionId: row.sessionId,
      threadId: threadIdIn(row.worktree),
      worktree: row.worktree,
      requirement: row.requirement,
      script: row.script,
      headSha: row.headSha,
      hostLabel: row.host?.label ?? null,
      startedAt,
      finishedAt: finishedAt === null || Number.isNaN(finishedAt) ? null : finishedAt,
      status: row.status,
      leaseWaitMs: row.leaseWaitMs ?? null,
      sessionStatus: row.sessionStatus,
      superseded: row.superseded,
    });
  }
  return { rows, skipped };
}

/** A run's verification sessions, newest first: the receipt on the Artifacts tab. */
export type ReceiptSession = {
  sessionId: string;
  headSha: string;
  sessionStatus: string;
  superseded: boolean;
  startedAt: number;
  passed: number;
  failed: number;
  running: number;
  other: number;
  requirements: string[];
  /** Where the commands ran, when the row says: an orb, CI, a laptop. */
  hostLabel: string | null;
  /** Head: reached the run through a commit on its pull request, not its worktree. */
  matchedBy: "worktree" | "head";
};

export function receiptSessions(rows: readonly VerificationRow[]): ReceiptSession[] {
  const sessions = new Map<string, ReceiptSession>();
  for (const row of rows) {
    const session = sessions.get(row.sessionId) ?? {
      sessionId: row.sessionId,
      headSha: row.headSha,
      sessionStatus: row.sessionStatus,
      superseded: row.superseded,
      startedAt: row.startedAt,
      passed: 0,
      failed: 0,
      running: 0,
      other: 0,
      requirements: [],
      hostLabel: row.hostLabel,
      matchedBy: row.matchedBy ?? "worktree",
    };
    session.startedAt = Math.min(session.startedAt, row.startedAt);
    if (row.finishedAt === null) session.running += 1;
    else if (row.status === "passed") session.passed += 1;
    else if (row.status === "failed") session.failed += 1;
    else session.other += 1;
    if (!session.requirements.includes(row.requirement)) session.requirements.push(row.requirement);
    sessions.set(row.sessionId, session);
  }
  return [...sessions.values()].sort((left, right) => right.startedAt - left.startedAt);
}
