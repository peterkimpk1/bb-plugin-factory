// The run index's SQLite store, in the plugin's own database.
//
// Threads are upserted from `threads.list`. Each thread's slim events are
// appended past a per-thread sequence cursor, so a pass reads only what is new.
// Each turn's closing reply, or the fact that it has none, is kept by the
// sequence of the event that ended the turn, so it is read once.
// Verification rows and the last result of each per-project command are kept
// here too. Everything is derived from BB or a command, so it can be rebuilt.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { StoredReply } from "./messages";
import type { SlimEvent, ThreadFacts, VerificationRow } from "./model";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const STORE_MIGRATIONS = [
  `CREATE TABLE threads (
     id TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE thread_events (
     thread_id TEXT NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL,
     PRIMARY KEY (thread_id, seq));
   CREATE TABLE thread_cursors (
     thread_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, read_updated_at INTEGER NOT NULL);
   CREATE TABLE verification_rows (
     session_id TEXT NOT NULL, command_id TEXT NOT NULL, project_id TEXT NOT NULL,
     thread_id TEXT, started_at INTEGER NOT NULL, payload TEXT NOT NULL,
     PRIMARY KEY (session_id, command_id));
   CREATE INDEX verification_rows_thread ON verification_rows(thread_id);
   CREATE TABLE command_results (
     project_id TEXT NOT NULL, kind TEXT NOT NULL, host_id TEXT NOT NULL,
     ran_at INTEGER NOT NULL, ok INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
     error TEXT, output TEXT,
     PRIMARY KEY (project_id, kind, host_id));`,
  // Closing replies; and every thread is read again from its first event, so
  // the message text stored before this (cut at 160 characters) is replaced
  // by the longer, redacted text.
  `CREATE TABLE turn_replies (
     thread_id TEXT NOT NULL, end_seq INTEGER NOT NULL, payload TEXT NOT NULL,
     PRIMARY KEY (thread_id, end_seq));
   UPDATE thread_cursors SET last_seq = 0, read_updated_at = 0;`,
  // The person who owns this BB was stored as "peter"; the plugin also runs
  // in other people's BB, so a turn they typed is now "you".
  `UPDATE thread_events SET payload = replace(payload, '"requester":"peter"', '"requester":"you"')
     WHERE payload LIKE '%"requester":"peter"%';`,
  // Receipts by commit: a row whose worktree names no run thread (an orb, CI,
  // an imported command) still belongs to a run when its head is a commit on
  // one of the run's branches. The commits each environment's branch has held.
  `ALTER TABLE verification_rows ADD COLUMN head_sha TEXT;
   UPDATE verification_rows SET head_sha = json_extract(payload, '$.headSha');
   CREATE INDEX verification_rows_head ON verification_rows(head_sha);
   CREATE TABLE environment_commits (
     environment_id TEXT NOT NULL, sha TEXT NOT NULL, seen_at INTEGER NOT NULL,
     PRIMARY KEY (environment_id, sha));`,
  // Spending: the index now keeps BB's token totals, each thread's provider
  // session id and which turns are a provider's native child turns. BB keeps
  // only each thread's latest totals, so every thread is read again once to
  // pick them up; the events already stored stay, and a turn read again
  // replaces its stored copy.
  `UPDATE thread_cursors SET last_seq = 0, read_updated_at = 0;`,
  // The Dashboard's date range (NM-3873): each range keeps its own result. The
  // metrics command ran with a fixed 7-day window before, so its rows are the
  // 7-day range's; other commands take no range ('').
  `CREATE TABLE command_results_ranged (
     project_id TEXT NOT NULL, kind TEXT NOT NULL, range_key TEXT NOT NULL, host_id TEXT NOT NULL,
     ran_at INTEGER NOT NULL, ok INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
     error TEXT, output TEXT,
     PRIMARY KEY (project_id, kind, range_key, host_id));
   INSERT INTO command_results_ranged
     SELECT project_id, kind, CASE kind WHEN 'metrics' THEN '7d' ELSE '' END, host_id, ran_at, ok, duration_ms, error, output FROM command_results;
   DROP TABLE command_results;
   ALTER TABLE command_results_ranged RENAME TO command_results;`,
];

export type CommandKind = "metrics" | "verification" | "engineering";
export type CommandResult = {
  projectId: string;
  kind: CommandKind;
  /** The date range the command ran for, such as "7d"; "" for a command that takes none. */
  rangeKey: string;
  hostId: string;
  ranAt: number;
  ok: boolean;
  durationMs: number;
  error: string | null;
  /**
   * The metrics JSON for `metrics`; the factory score report for
   * `engineering`, as its parser left it (redacted and bounded); null for
   * `verification`, whose rows are stored.
   */
  output: string | null;
};

export type ThreadCursor = { lastSeq: number; readUpdatedAt: number };

export function createStore(db: Database) {
  const upsertThread = db.prepare(
    `INSERT INTO threads (id, payload, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
  );
  const insertEvent = db.prepare(
    `INSERT INTO thread_events (thread_id, seq, payload) VALUES (?, ?, ?)
     ON CONFLICT(thread_id, seq) DO UPDATE SET payload = excluded.payload`,
  );
  const upsertReply = db.prepare(
    `INSERT INTO turn_replies (thread_id, end_seq, payload) VALUES (?, ?, ?)
     ON CONFLICT(thread_id, end_seq) DO UPDATE SET payload = excluded.payload`,
  );
  const setCursor = db.prepare(
    `INSERT INTO thread_cursors (thread_id, last_seq, read_updated_at) VALUES (?, ?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET last_seq = excluded.last_seq, read_updated_at = excluded.read_updated_at`,
  );
  const upsertRow = db.prepare(
    `INSERT INTO verification_rows (session_id, command_id, project_id, thread_id, started_at, payload, head_sha) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, command_id) DO UPDATE SET payload = excluded.payload, thread_id = excluded.thread_id, head_sha = excluded.head_sha`,
  );
  const upsertCommit = db.prepare(
    `INSERT INTO environment_commits (environment_id, sha, seen_at) VALUES (?, ?, ?)
     ON CONFLICT(environment_id, sha) DO UPDATE SET seen_at = excluded.seen_at`,
  );
  const upsertResult = db.prepare(
    `INSERT INTO command_results (project_id, kind, range_key, host_id, ran_at, ok, duration_ms, error, output) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, kind, range_key, host_id) DO UPDATE SET ran_at = excluded.ran_at, ok = excluded.ok,
       duration_ms = excluded.duration_ms, error = excluded.error,
       output = CASE WHEN excluded.ok = 1 THEN excluded.output ELSE command_results.output END`,
  );
  const transaction = <T>(work: () => T): T => db.transaction(work)();

  return {
    upsertThreads(threads: readonly ThreadFacts[]): void {
      transaction(() => {
        for (const thread of threads) upsertThread.run(thread.id, JSON.stringify(thread), thread.createdAt, thread.updatedAt);
      });
    },
    threads(): ThreadFacts[] {
      return (db.prepare(`SELECT payload FROM threads`).all() as { payload: string }[]).map((row) => JSON.parse(row.payload) as ThreadFacts);
    },
    cursor(threadId: string): ThreadCursor {
      const row = db.prepare(`SELECT last_seq, read_updated_at FROM thread_cursors WHERE thread_id = ?`).get(threadId) as
        | { last_seq: number; read_updated_at: number }
        | undefined;
      return row === undefined ? { lastSeq: 0, readUpdatedAt: 0 } : { lastSeq: row.last_seq, readUpdatedAt: row.read_updated_at };
    },
    /** Every thread's cursor in one read. */
    cursors(): Map<string, ThreadCursor> {
      const rows = db.prepare(`SELECT thread_id, last_seq, read_updated_at FROM thread_cursors`).all() as { thread_id: string; last_seq: number; read_updated_at: number }[];
      return new Map(rows.map((row) => [row.thread_id, { lastSeq: row.last_seq, readUpdatedAt: row.read_updated_at }]));
    },
    /** Appends one read's events and moves the cursor in the same transaction. */
    appendEvents(threadId: string, events: readonly SlimEvent[], cursor: ThreadCursor): void {
      transaction(() => {
        for (const event of events) insertEvent.run(threadId, event.seq, JSON.stringify(event));
        setCursor.run(threadId, cursor.lastSeq, cursor.readUpdatedAt);
      });
    },
    events(threadIds: readonly string[]): Map<string, SlimEvent[]> {
      const result = new Map<string, SlimEvent[]>(threadIds.map((id) => [id, []]));
      const select = db.prepare(`SELECT payload FROM thread_events WHERE thread_id = ? ORDER BY seq`);
      for (const id of threadIds) {
        result.set(id, (select.all(id) as { payload: string }[]).map((row) => JSON.parse(row.payload) as SlimEvent));
      }
      return result;
    },
    /**
     * One thread's latest events before `before` (all of them when null), at
     * most `limit`, and whether older ones exist. Feeds one page of the
     * conversation pane without reading the whole thread.
     */
    latestEvents(threadId: string, before: number | null, limit: number): { events: SlimEvent[]; more: boolean } {
      const rows = db
        .prepare(`SELECT payload FROM thread_events WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`)
        .all(threadId, before ?? Number.MAX_SAFE_INTEGER, limit + 1) as { payload: string }[];
      return { events: rows.slice(0, limit).map((row) => JSON.parse(row.payload) as SlimEvent), more: rows.length > limit };
    },
    /** What the service read of one thread's closing replies, by the turn's end sequence. */
    replies(threadId: string): Map<number, StoredReply> {
      const rows = db.prepare(`SELECT end_seq, payload FROM turn_replies WHERE thread_id = ?`).all(threadId) as { end_seq: number; payload: string }[];
      return new Map(rows.map((row) => [row.end_seq, JSON.parse(row.payload) as StoredReply]));
    },
    putReply(threadId: string, endSeq: number, reply: StoredReply): void {
      upsertReply.run(threadId, endSeq, JSON.stringify(reply));
    },
    putVerificationRows(projectId: string, rows: readonly VerificationRow[]): void {
      transaction(() => {
        for (const row of rows) upsertRow.run(row.sessionId, row.commandId, projectId, row.threadId, row.startedAt, JSON.stringify(row), row.headSha === "" ? null : row.headSha);
      });
    },
    /** Record the commits an environment's branch holds now; earlier ones stay, so a rebased or merged branch keeps its receipts. */
    putCommits(environmentId: string, shas: readonly string[], at: number): void {
      transaction(() => {
        for (const sha of shas) upsertCommit.run(environmentId, sha, at);
      });
    },
    /**
     * A run's verification rows: those whose worktree names one of its
     * threads, then those whose head is a commit on one of its environments'
     * branches. Each row once, oldest first.
     */
    verificationRows(threadIds: readonly string[], environmentIds: readonly string[] = []): VerificationRow[] {
      const byThread = db.prepare(`SELECT payload FROM verification_rows WHERE thread_id = ?`);
      const byHead = db.prepare(
        `SELECT DISTINCT r.payload FROM environment_commits c JOIN verification_rows r ON r.head_sha = c.sha WHERE c.environment_id = ?`,
      );
      const rows = new Map<string, VerificationRow>();
      const add = (payload: string, matchedBy: "worktree" | "head") => {
        const row = JSON.parse(payload) as VerificationRow;
        const key = `${row.sessionId}\u0000${row.commandId}`;
        if (!rows.has(key)) rows.set(key, { ...row, matchedBy });
      };
      for (const id of threadIds) for (const row of byThread.all(id) as { payload: string }[]) add(row.payload, "worktree");
      for (const id of environmentIds) for (const row of byHead.all(id) as { payload: string }[]) add(row.payload, "head");
      return [...rows.values()].sort((left, right) => left.startedAt - right.startedAt);
    },
    putCommandResult(result: CommandResult): void {
      upsertResult.run(
        result.projectId,
        result.kind,
        result.rangeKey,
        result.hostId,
        result.ranAt,
        result.ok ? 1 : 0,
        result.durationMs,
        result.error,
        result.output,
      );
    },
    commandResults(projectId: string, kind: CommandKind, rangeKey = ""): CommandResult[] {
      const rows = db
        .prepare(`SELECT * FROM command_results WHERE project_id = ? AND kind = ? AND range_key = ? ORDER BY host_id`)
        .all(projectId, kind, rangeKey) as {
        project_id: string;
        kind: CommandKind;
        range_key: string;
        host_id: string;
        ran_at: number;
        ok: number;
        duration_ms: number;
        error: string | null;
        output: string | null;
      }[];
      return rows.map((row) => ({
        projectId: row.project_id,
        kind: row.kind,
        rangeKey: row.range_key,
        hostId: row.host_id,
        ranAt: row.ran_at,
        ok: row.ok === 1,
        durationMs: row.duration_ms,
        error: row.error,
        output: row.output,
      }));
    },
    /** Drops threads, events and rows older than the window, and results of ranges no one asked for since, so the store stays bounded. */
    prune(cutoff: number, keepRange: string): void {
      transaction(() => {
        const stale = db.prepare(`SELECT id FROM threads WHERE updated_at < ?`).all(cutoff) as { id: string }[];
        const dropEvents = db.prepare(`DELETE FROM thread_events WHERE thread_id = ?`);
        const dropCursor = db.prepare(`DELETE FROM thread_cursors WHERE thread_id = ?`);
        const dropReplies = db.prepare(`DELETE FROM turn_replies WHERE thread_id = ?`);
        const dropThread = db.prepare(`DELETE FROM threads WHERE id = ?`);
        for (const { id } of stale) {
          dropEvents.run(id);
          dropCursor.run(id);
          dropReplies.run(id);
          dropThread.run(id);
        }
        db.prepare(`DELETE FROM verification_rows WHERE started_at < ?`).run(cutoff);
        db.prepare(`DELETE FROM environment_commits WHERE seen_at < ?`).run(cutoff);
        db.prepare(`DELETE FROM command_results WHERE range_key NOT IN ('', ?) AND ran_at < ?`).run(keepRange, Date.now() - 2 * 86_400_000);
      });
    },
  };
}
export type Store = ReturnType<typeof createStore>;
