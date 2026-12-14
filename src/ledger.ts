// Reads the Factory ledger out of the plugin's own SQLite store
// (<BB data dir>/plugins/factory-views/data.db on the BB server host), read
// only, for scripts/factory-spending.mjs --db. It takes the threads (provider
// and fork source included) and the events spending needs: requests (model
// and seat), identities (the provider session id, where a transcript is),
// token totals, and the turns a provider marks as native child turns.
import type { SlimEvent, ThreadFacts } from "./model";
import { taskKeyIn } from "./runs";
import type { LedgerThread } from "./spending";

/** The little of a SQLite handle this needs; better-sqlite3 and node:sqlite both have it. */
export type ReadableDatabase = { prepare(sql: string): { all(...params: unknown[]): unknown[] } };

export type LedgerThreadFacts = LedgerThread & { projectId: string; providerId: string; sourceThreadId: string | null; taskKey: string | null; sessionIds: string[] };
export type Ledger = { threads: LedgerThreadFacts[]; events: Record<string, SlimEvent[]> };

export function readLedger(db: ReadableDatabase): Ledger {
  const threads = (db.prepare(`SELECT payload FROM threads ORDER BY created_at, id`).all() as { payload: string }[]).map((row) => JSON.parse(row.payload) as ThreadFacts);
  const rows = db
    .prepare(
      `SELECT thread_id, payload FROM thread_events
       WHERE json_extract(payload, '$.type') IN ('request', 'identity', 'token-usage')
          OR (json_extract(payload, '$.type') = 'turn-started' AND json_extract(payload, '$.parentToolCallId') IS NOT NULL)
       ORDER BY thread_id, seq`,
    )
    .all() as { thread_id: string; payload: string }[];
  const events: Record<string, SlimEvent[]> = {};
  for (const row of rows) (events[row.thread_id] ??= []).push(JSON.parse(row.payload) as SlimEvent);
  return {
    threads: threads.map((thread) => ({
      id: thread.id,
      parentId: thread.parentId,
      title: thread.title,
      createdAt: thread.createdAt,
      projectId: thread.projectId,
      providerId: thread.providerId,
      sourceThreadId: thread.sourceThreadId ?? null,
      taskKey: taskKeyIn(thread.title),
      // Oldest first, as BB recorded them.
      sessionIds: [...new Set((events[thread.id] ?? []).flatMap((event) => (event.type === "identity" ? [event.sessionId] : [])))],
    })),
    events,
  };
}
