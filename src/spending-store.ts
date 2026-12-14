// The spending section from the plugin's own store: its ledger of threads and
// token totals, priced per call from Claude Code's transcripts where they are
// found, the way Burn prices them. The host worker runs this on the BB server
// host for the Dashboard; scripts/factory-spending.mjs --db runs it by hand.
// Everything here only reads.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Ledger, LedgerThreadFacts } from "./ledger";
import type { SpendingCommandInput } from "./spending";
import { forkedFromSessions, threadTranscriptRecords, type TranscriptFile, type TranscriptSession } from "./transcripts";

// Burn reads at most 32 session ids per thread, the thread id among them, and
// the latest 32 of a fork's source (extensions/bb/sources.ts).
const SESSIONS_MAX = 32;
const SAFE_ID = /^[a-zA-Z0-9_-]+$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether this machine's BB daemon reaches its server on loopback, so the
 * server, and the plugin's store beside it, are on this machine. `status` is
 * what the daemon's /status answers.
 */
export function isServerHost(status: unknown): boolean {
  const serverUrl = typeof status === "object" && status !== null ? (status as { serverUrl?: unknown }).serverUrl : undefined;
  if (typeof serverUrl !== "string") return false;
  try {
    return LOOPBACK.has(new URL(serverUrl).hostname);
  } catch {
    return false;
  }
}

/** Claude Code's projects directory, as Burn resolves it. */
export function defaultClaudeProjects(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
}

function subagentFiles(dir: string): string[] {
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return names.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return subagentFiles(path);
    return entry.isFile() && entry.name.startsWith("agent-") && entry.name.endsWith(".jsonl") ? [path] : [];
  });
}

/** A session's transcript files (<projects>/<project>/<session>.jsonl and its subagents), or null when none holds it. */
export function sessionFiles(projectsDir: string, sessionId: string): TranscriptFile[] | null {
  if (!SAFE_ID.test(sessionId)) return null;
  let projects;
  try {
    projects = readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return null;
  }
  const files: TranscriptFile[] = [];
  for (const project of projects) {
    const main = join(projectsDir, project.name, `${sessionId}.jsonl`);
    if (!existsSync(main) || !statSync(main).isFile()) continue;
    files.push({ content: readFileSync(main, "utf8"), subagent: false });
    for (const path of subagentFiles(join(projectsDir, project.name, sessionId, "subagents"))) files.push({ content: readFileSync(path, "utf8"), subagent: true });
  }
  return files.length === 0 ? null : files;
}

function found(projects: string, ids: readonly string[]): TranscriptSession[] {
  return ids.flatMap((sessionId) => {
    const files = sessionFiles(projects, sessionId);
    return files === null ? [] : [{ sessionId, files }];
  });
}

/** A Claude Code thread's records from its transcripts, as Burn reads them, or null when none is found. */
function threadTranscripts(thread: LedgerThreadFacts, ledger: Ledger, projects: string) {
  const own = [...new Set([...thread.sessionIds, thread.id])].slice(-SESSIONS_MAX).filter((id) => !id.startsWith("thr_"));
  const sessions = found(projects, own);
  if (sessions.length === 0) return null;
  // A fork's source: BB's sourceThreadId, and the sessions its copied lines name.
  const source = ledger.threads.find((entry) => entry.id === thread.sourceThreadId);
  const named = forkedFromSessions(sessions);
  const isFork = thread.sourceThreadId !== null || named.length > 0;
  const parents = found(projects, [...new Set([...(source?.sessionIds ?? []).slice(-SESSIONS_MAX), ...named])]);
  const fork = isFork ? { parents, since: thread.createdAt ?? Number.NEGATIVE_INFINITY } : null;
  return { records: threadTranscriptRecords(thread.id, sessions, fork), partial: sessions.length < own.length };
}

export type StoreSpendingOptions = {
  since: string;
  until: string;
  mergedPrs: number | null;
  /** Only this BB project's threads; null prices every thread in the store. */
  projectId: string | null;
  /** Claude Code's projects directory; null prices every thread from BB's token totals. */
  claudeProjects: string | null;
  /** Task keys to epics. */
  epics?: Record<string, string>;
};

/** The spending input for the store's ledger: its threads, their token events and the transcripts found. */
export function storeSpendingInput(ledger: Ledger, options: StoreSpendingOptions): SpendingCommandInput {
  const threads = options.projectId === null ? ledger.threads : ledger.threads.filter((thread) => thread.projectId === options.projectId);
  const kept = new Set(threads.map((thread) => thread.id));
  const transcripts: NonNullable<SpendingCommandInput["transcripts"]> = {};
  const notes: string[] = [];
  if (options.claudeProjects !== null) {
    let missing = 0;
    let partial = 0;
    for (const thread of threads) {
      if (thread.providerId !== "claude-code" || thread.sessionIds.length === 0) continue;
      const read = threadTranscripts(thread, ledger, options.claudeProjects);
      if (read === null) {
        missing += 1;
        continue;
      }
      if (read.partial) partial += 1;
      transcripts[thread.id] = read.records;
    }
    if (missing > 0) notes.push(`${missing} Claude Code ${missing === 1 ? "thread has" : "threads have"} no transcript on this machine.`);
    if (partial > 0) notes.push(`${partial} Claude Code ${partial === 1 ? "thread has a session" : "threads have sessions"} with no transcript on this machine; as in Burn, only the sessions found count.`);
  }
  const epics = options.epics ?? {};
  return {
    window: { since: options.since, until: options.until },
    mergedPrs: options.mergedPrs,
    threads: threads.map((thread) => ({ ...thread, epic: thread.taskKey === null ? null : (epics[thread.taskKey] ?? null) })),
    events: Object.fromEntries(Object.entries(ledger.events).filter(([id]) => kept.has(id))),
    transcripts,
    notes,
  };
}
