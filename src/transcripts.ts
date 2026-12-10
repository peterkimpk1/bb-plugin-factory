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
import type { TokenRecord } from "./pricing";

export type TranscriptFile = { content: string; subagent: boolean };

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

/** One record per API call in a session's transcript files, oldest first. */
export function claudeTranscriptRecords(threadId: string, sessionId: string, files: readonly TranscriptFile[]): TokenRecord[] {
  const calls = new Map<string, Entry>();
  for (const file of [...files].sort((left, right) => Number(left.subagent) - Number(right.subagent))) {
    for (const [id, entry] of fileEntries(file.content, sessionId)) {
      if (!file.subagent || !calls.has(id)) calls.set(id, entry);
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
