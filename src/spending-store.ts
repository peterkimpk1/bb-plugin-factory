// The spending section from the plugin's own store: its ledger of threads and
// token totals, priced per call from Claude Code's transcripts where they are
// found, the way Burn prices them. The host worker runs this on the BB server
// host for the Dashboard; scripts/factory-spending.mjs --db runs it by hand.
// Everything here only reads. A thread with no activity in the range is not
// priced and its transcript is never opened, and the reads are async, so the
// host worker stays free for the other commands it runs.
import { readdir, readFile, stat } from "node:fs/promises";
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

async function subagentFiles(dir: string): Promise<string[]> {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const paths: string[] = [];
  for (const entry of names) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) paths.push(...(await subagentFiles(path)));
    else if (entry.isFile() && entry.name.startsWith("agent-") && entry.name.endsWith(".jsonl")) paths.push(path);
  }
  return paths;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** A session's transcript files (<projects>/<project>/<session>.jsonl and its subagents), or null when none holds it. */
export async function sessionFiles(projectsDir: string, sessionId: string): Promise<TranscriptFile[] | null> {
  if (!SAFE_ID.test(sessionId)) return null;
  let projects;
  try {
    projects = (await readdir(projectsDir, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  } catch {
    return null;
  }
  const files: TranscriptFile[] = [];
  for (const project of projects) {
    const main = join(projectsDir, project.name, `${sessionId}.jsonl`);
    if (!(await isFile(main))) continue;
    files.push({ content: await readFile(main, "utf8"), subagent: false });
    for (const path of await subagentFiles(join(projectsDir, project.name, sessionId, "subagents"))) files.push({ content: await readFile(path, "utf8"), subagent: true });
  }
  return files.length === 0 ? null : files;
}

async function found(projects: string, ids: readonly string[]): Promise<TranscriptSession[]> {
  const sessions: TranscriptSession[] = [];
  for (const sessionId of ids) {
    const files = await sessionFiles(projects, sessionId);
    if (files !== null) sessions.push({ sessionId, files });
  }
  return sessions;
}

/** A Claude Code thread's records from its transcripts, as Burn reads them, or null when none is found. */
async function threadTranscripts(thread: LedgerThreadFacts, ledger: Ledger, projects: string) {
  const own = [...new Set([...thread.sessionIds, thread.id])].slice(-SESSIONS_MAX).filter((id) => !id.startsWith("thr_"));
  const sessions = await found(projects, own);
  if (sessions.length === 0) return null;
  // A fork's source: BB's sourceThreadId, and the sessions its copied lines name.
  const source = ledger.threads.find((entry) => entry.id === thread.sourceThreadId);
  const named = forkedFromSessions(sessions);
  const isFork = thread.sourceThreadId !== null || named.length > 0;
  const parents = await found(projects, [...new Set([...(source?.sessionIds ?? []).slice(-SESSIONS_MAX), ...named])]);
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

/**
 * Whether a thread was active in [since, until): created before the range ends
 * and its last recorded event (a request, its identity or a token total) at or
 * after the range starts. Anything else has nothing in the range to price.
 */
function activeIn(thread: LedgerThreadFacts, events: Ledger["events"], since: number, until: number): boolean {
  const own = events[thread.id] ?? [];
  const first = thread.createdAt ?? own[0]?.at ?? Number.NEGATIVE_INFINITY;
  const last = own.reduce((latest, event) => Math.max(latest, event.at), thread.createdAt ?? Number.NEGATIVE_INFINITY);
  return first < until && last >= since;
}

/**
 * The spending input for the store's ledger. Only threads active in the range
 * are priced: their token events, and their transcripts, the only reads that
 * touch disk. What a priced thread's spend depends on stays whole: every
 * thread fact of the project (a parent sets a thread's stage, any thread of
 * its run can name its epic), and each priced fork's source with its events
 * (where a fork's running total started). Those carry no spend in the range,
 * since a thread not active in it has no token total inside it.
 */
export async function storeSpendingInput(ledger: Ledger, options: StoreSpendingOptions): Promise<SpendingCommandInput> {
  const since = Date.parse(options.since);
  const until = Date.parse(options.until);
  const inProject = ledger.threads.filter((thread) => options.projectId === null || thread.projectId === options.projectId);
  const priced = inProject.filter((thread) => activeIn(thread, ledger.events, since, until));
  const sources = new Set(priced.flatMap((thread) => (thread.sourceThreadId === null ? [] : [thread.sourceThreadId])));
  const withEvents = new Set([...priced.map((thread) => thread.id), ...sources]);
  const projectIds = new Set(inProject.map((thread) => thread.id));
  const threads = [...inProject, ...ledger.threads.filter((thread) => sources.has(thread.id) && !projectIds.has(thread.id))];
  const transcripts: NonNullable<SpendingCommandInput["transcripts"]> = {};
  const notes: string[] = [];
  if (options.claudeProjects !== null) {
    let missing = 0;
    let partial = 0;
    for (const thread of priced) {
      if (thread.providerId !== "claude-code" || thread.sessionIds.length === 0) continue;
      const read = await threadTranscripts(thread, ledger, options.claudeProjects);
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
    events: Object.fromEntries(Object.entries(ledger.events).filter(([id]) => withEvents.has(id))),
    transcripts,
    notes,
  };
}
