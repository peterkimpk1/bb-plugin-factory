// A Claude Code session transcript read into one token record per API call,
// the way the Burn plugin reads it, so spend from it reconciles with Burn for
// the same threads and days: long-context tiers per call, calls split at UTC
// midnight, one-hour cache writes, subagents included.
//
// As in Burn: only `assistant` lines with a message id, usage and a valid
// timestamp count; a line naming another session is skipped; a message seen
// more than once keeps its first time and its last usage; the main session
// comes first and a subagent's copy of a message the main session has is not
// counted again. Lines that are not JSON (a file still being written) are
// skipped. Pure: scripts/lib/sources.mjs reads the files.
//
// A fork's transcript starts with copies of its source's lines: the new
// session id, but the source's message ids and times (thr_qrhwh6ufhv's
// session holds 392 of its source's calls). As in Burn's server and host
// (extensions/bb/sources.ts, host/claude-sessions.ts), a fork drops every
// message id its source's sessions hold, main and subagent files alike, and
// every line dated before the fork was created. One hop is enough: the
// source's own transcript holds the copies it took from its source.
import type { TokenRecord } from "./pricing";

export type TranscriptFile = { content: string; subagent: boolean };
/** One provider session's transcript files: its main file and its subagents'. */
export type TranscriptSession = { sessionId: string; files: readonly TranscriptFile[] };
/** A fork's source sessions and when the fork was created. */
export type ForkSource = { parents: readonly TranscriptSession[]; since: number };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

type Entry = { at: number; model: string; usage: Record<string, unknown> };

function fileEntries(content: string, sessionId: string): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  for (const line of content.split("\n")) {
    if (line.trim() === "") continue;
    let value: Record<string, unknown> | null;
    try {
      value = record(JSON.parse(line));
    } catch {
      continue;
    }
    if (value === null || (typeof value.sessionId === "string" && value.sessionId !== sessionId)) continue;
    const message = record(value.message);
    const usage = record(message?.usage);
    const at = typeof value.timestamp === "string" ? Date.parse(value.timestamp) : Number.NaN;
    if (value.type !== "assistant" || message === null || usage === null || typeof message.id !== "string" || !Number.isFinite(at)) continue;
    const known = entries.get(message.id);
    entries.set(message.id, { at: known?.at ?? at, model: typeof message.model === "string" ? message.model : "unknown", usage });
  }
  return entries;
}

/**
 * One record per API call in a session's transcript files, oldest first,
 * leaving out the message ids in `inherited` and lines dated before `since`.
 */
export function claudeTranscriptRecords(
  threadId: string,
  sessionId: string,
  files: readonly TranscriptFile[],
  keep: { inherited?: ReadonlySet<string>; since?: number } = {},
): TokenRecord[] {
  const kept = (id: string, entry: Entry) => !(keep.inherited?.has(id) ?? false) && (keep.since === undefined || entry.at >= keep.since);
  const calls = new Map<string, Entry>();
  for (const file of [...files].sort((left, right) => Number(left.subagent) - Number(right.subagent))) {
    for (const [id, entry] of fileEntries(file.content, sessionId)) {
      if (kept(id, entry) && (!file.subagent || !calls.has(id))) calls.set(id, entry);
    }
  }
  return [...calls.values()]
    .sort((left, right) => left.at - right.at)
    .map(({ at, model, usage }) => {
      const cacheWrite = count(usage.cache_creation_input_tokens);
      const oneHour = count(record(usage.cache_creation)?.ephemeral_1h_input_tokens);
      return {
        threadId,
        at,
        model,
        uncachedInput: count(usage.input_tokens),
        cachedInput: count(usage.cache_read_input_tokens),
        cacheWrite,
        output: count(usage.output_tokens),
        ...(oneHour > 0 ? { cacheWrite1h: Math.min(oneHour, cacheWrite) } : {}),
        perCall: true,
      };
    });
}

/** Every message id a fork's source sessions hold: what the fork copied. */
export function inheritedMessageIds(parents: readonly TranscriptSession[]): Set<string> {
  const ids = new Set<string>();
  for (const parent of parents) for (const file of parent.files) for (const id of fileEntries(file.content, parent.sessionId).keys()) ids.add(id);
  return ids;
}

/**
 * A thread's records from its sessions, each counted on its own as Burn does,
 * leaving out what a fork copied from its source.
 */
export function threadTranscriptRecords(threadId: string, sessions: readonly TranscriptSession[], fork: ForkSource | null): TokenRecord[] {
  const keep = fork === null ? {} : { inherited: inheritedMessageIds(fork.parents), since: fork.since };
  return sessions.flatMap((session) => claudeTranscriptRecords(threadId, session.sessionId, session.files, keep)).sort((left, right) => left.at - right.at);
}

/**
 * The sessions a transcript's copied lines came from (Claude Code's
 * `forkedFrom.sessionId`), first seen first: a fork's source when BB's
 * thread facts do not name it.
 */
export function forkedFromSessions(sessions: readonly TranscriptSession[]): string[] {
  const found = new Set<string>();
  for (const session of sessions) {
    for (const file of session.files) {
      if (file.subagent) continue;
      for (const line of file.content.split("\n")) {
        if (!line.includes('"forkedFrom"')) continue;
        let value: Record<string, unknown> | null;
        try {
          value = record(JSON.parse(line));
        } catch {
          continue;
        }
        const source = record(value?.forkedFrom)?.sessionId;
        if (typeof source === "string" && source !== session.sessionId) found.add(source);
      }
    }
  }
  return [...found];
}
