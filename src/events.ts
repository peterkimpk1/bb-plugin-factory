// Thread events in, turns and waits out.
//
// `slimEvent` cuts a raw BB thread event down to the few fields the index
// keeps, so the store stays small. A message's text is kept redacted and
// bounded (MESSAGE_MAX); the full message stays in BB. `deriveActivity` turns
// one thread's slim events into turns, questions and usage limits, and
// `closingReply` picks a turn's closing reply from its last items. All pure.
//
// The turn reading is adapted from `turnsFromEvents` in lpbaril's Software
// Factory (Apache-2.0): a turn opens on `turn/started` and closes on
// `turn/completed`, and a new start with no end in between means the last
// turn was cut off.
import type { Requester, SlimEvent, ThreadActivity, Turn, TurnOutcome } from "./model";
import { redact } from "./redact";
import { tokenCounts } from "./tokens";

/** The raw event types the indexer asks BB for. */
export const INDEXED_EVENT_TYPES = [
  "client/turn/requested",
  "turn/started",
  "turn/completed",
  "system/interaction/lifecycle",
  "provider/error",
  "thread/tokenUsage/updated",
  "thread/identity",
] as const;

/** BB Tasks delivers a task-comment notification as a user message with this prefix. */
const NOTIFICATION_RE = /^New comment on task [A-Z][A-Z0-9]*-\d+ from /;
const AUTOMATION_RE = /^\[bb automation /;
/** The most of one message or reply the index keeps: the row's preview and a bounded remainder. */
export const MESSAGE_MAX = 2000;
/** A turn's closing reply is looked for among this many of its last items. */
export const REPLY_SCAN = 8;

export type RawEvent = { seq: number | string; type: string; createdAt: number | string; data?: unknown; scope?: unknown };
type ThreadContext = { hasParent: boolean };

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}
/** Redacted first, then cut, so a cut never leaves half a credential behind. */
function safeText(value: unknown, max: number): string {
  return typeof value === "string" ? redact(value.slice(0, max + 400)).slice(0, max) : "";
}
function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
function eventMs(value: number | string): number {
  return typeof value === "number" ? value : Date.parse(value);
}

/**
 * Who asked for a turn. An agent's `bb thread spawn` and an automation's run
 * are both recorded with initiator "user", so the thread's parent and the
 * automation marker tell them apart from you, the person who owns this BB.
 */
export function classifyRequester(data: Record<string, unknown>, thread: ThreadContext): Requester {
  if (data.initiator === "agent") return "agent";
  if (data.initiator === "system") return "system";
  const first = text(record((data.input as unknown[] | undefined)?.[0]).text, 400);
  if (NOTIFICATION_RE.test(first)) return "notification";
  if (data.originPluginId === "automations" || AUTOMATION_RE.test(first)) return "automation";
  if (data.source === "spawn" && thread.hasParent) return "agent";
  return "you";
}

/** "...available at 2026-11-28T17:00:00.156Z..." in an Account Pooler 429. */
const AVAILABLE_AT_RE = /available at (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/;

export function slimEvent(raw: RawEvent, thread: ThreadContext): SlimEvent | null {
  const seq = Number(raw.seq);
  const at = eventMs(raw.createdAt);
  if (!Number.isFinite(seq) || !Number.isFinite(at)) return null;
  const data = record(raw.data);
  switch (raw.type) {
    case "client/turn/requested": {
      const execution = record(data.execution);
      return {
        seq,
        at,
        type: "request",
        requester: classifyRequester(data, thread),
        model: stringOrNull(execution.model),
        reasoning: stringOrNull(execution.reasoningLevel),
        permission: stringOrNull(execution.permissionMode),
        senderThreadId: stringOrNull(data.senderThreadId),
        ...(stringOrNull(execution.seat) === null ? {} : { seat: stringOrNull(execution.seat) }),
        text: safeText(record((data.input as unknown[] | undefined)?.[0]).text, MESSAGE_MAX),
      };
    }
    case "turn/started": {
      const scope = record(raw.scope);
      const turnId = scope.kind === "turn" ? stringOrNull(scope.turnId) : null;
      const parentToolCallId = stringOrNull(data.parentToolCallId);
      return turnId === null || parentToolCallId === null ? { seq, at, type: "turn-started" } : { seq, at, type: "turn-started", turnId, parentToolCallId };
    }
    case "turn/completed": {
      const status = data.status;
      const outcome: TurnOutcome = status === "failed" || status === "interrupted" ? status : "completed";
      return { seq, at, type: "turn-completed", outcome, error: stringOrNull(safeText(record(data.error).message, 300)) };
    }
    case "system/interaction/lifecycle": {
      const interaction = record(data.interaction);
      const payload = record(interaction.payload);
      const id = stringOrNull(interaction.id);
      if (id === null) return null;
      const questions = Array.isArray(payload.questions) ? payload.questions : [];
      return {
        seq,
        at,
        type: "interaction",
        interactionId: id,
        status: text(interaction.status, 40),
        kind: text(payload.kind, 40),
        prompt: safeText(record(questions[0]).prompt, 200),
      };
    }
    case "provider/error": {
      const info = record(data.errorInfo);
      if (info.category !== "rate-limit" && info.httpStatusCode !== 429) return null;
      const detail = safeText(data.detail, 300);
      const until = AVAILABLE_AT_RE.exec(detail)?.[1];
      return { seq, at, type: "usage-limit", until: until === undefined ? null : Date.parse(until), detail };
    }
    case "thread/tokenUsage/updated": {
      const usage = record(data.tokenUsage);
      const counts = tokenCounts(usage.total);
      if (counts === null) return null;
      const ttl = usage.promptCacheTtlMs;
      const scope = record(raw.scope);
      const turnId = scope.kind === "turn" ? stringOrNull(scope.turnId) : null;
      return {
        seq,
        at,
        type: "token-usage",
        ...counts,
        cacheTtlMs: typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0 ? ttl : null,
        turnId,
        runId: turnId === null ? null : turnId.replace(/-t\d+$/, ""),
        sessionId: stringOrNull(data.providerThreadId),
        last: tokenCounts(usage.last),
      };
    }
    case "thread/identity": {
      const sessionId = stringOrNull(data.providerThreadId);
      return sessionId === null ? null : { seq, at, type: "identity", sessionId: sessionId.slice(0, 200) };
    }
    default:
      return null;
  }
}

/**
 * Turns, questions and usage limits from one thread's slim events, in any
 * order. `settled` says the thread is no longer working (idle or in error), so
 * a turn that never reported an end is closed as cut off at the last event.
 */
export function deriveActivity(threadId: string, events: readonly SlimEvent[], settled: boolean): ThreadActivity {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  const turns: Turn[] = [];
  const questions = new Map<string, { start: number; end: number | null; prompt: string }>();
  const limits: { start: number; end: number | null; detail: string }[] = [];
  let pending: Extract<SlimEvent, { type: "request" }> | null = null;
  let firstRequest: ThreadActivity["firstRequest"] = null;
  let model: string | null = null;
  let reasoning: string | null = null;
  let permission: string | null = null;
  let open: Turn | null = null;
  let lastFailure: ThreadActivity["lastFailure"] = null;
  let lastAt: number | null = null;
  let latestEventAt: number | null = null;
  let lastSeq = 0;

  const close = (outcome: TurnOutcome, endedAt: number, endSeq: number) => {
    if (open === null) return;
    turns.push({ ...open, outcome, endedAt, endSeq });
    open = null;
  };

  for (const event of ordered) {
    if (event.type === "request") {
      pending = event;
      firstRequest ??= { at: event.at, requester: event.requester, text: event.text };
      model = event.model ?? model;
      reasoning = event.reasoning ?? reasoning;
      permission = event.permission ?? permission;
    } else if (event.type === "turn-started") {
      if (open !== null) close("interrupted", lastAt ?? event.at, event.seq);
      open = {
        threadId,
        startSeq: event.seq,
        startedAt: event.at,
        endedAt: null,
        endSeq: null,
        outcome: "running",
        requester: pending?.requester ?? "system",
        model: pending?.model ?? model,
        reasoning: pending?.reasoning ?? reasoning,
      };
      pending = null;
      for (const limit of limits) if (limit.end === null) limit.end = event.at;
    } else if (event.type === "turn-completed") {
      close(event.outcome, event.at, event.seq);
      if (event.outcome === "failed") lastFailure = { at: event.at, error: event.error };
    } else if (event.type === "interaction") {
      const known = questions.get(event.interactionId);
      if (event.status === "pending") {
        if (known === undefined) questions.set(event.interactionId, { start: event.at, end: null, prompt: event.prompt });
      } else if (known !== undefined && known.end === null) {
        known.end = event.at;
      }
    } else if (event.type === "usage-limit") {
      const last = limits.at(-1);
      if (last !== undefined && (last.end === null || last.end >= event.at)) {
        if (event.until !== null && last.end !== null) last.end = Math.max(last.end, event.until);
      } else {
        limits.push({ start: event.at, end: event.until, detail: event.detail });
      }
    }
    latestEventAt = Math.max(latestEventAt ?? event.at, event.at);
    lastAt = event.at;
    lastSeq = event.seq;
  }
  if (open !== null && settled && lastAt !== null) close("interrupted", lastAt, lastSeq + 1);
  if (open !== null) turns.push(open);
  return {
    turns,
    latestEventAt,
    firstRequest,
    questions: [...questions.values()],
    usageLimits: limits,
    model,
    reasoning,
    permission,
    lastFailure,
  };
}

/**
 * A turn's closing reply: the last message the agent itself wrote before the
 * turn ended. `items` are the turn's last `item/completed` events, newest
 * first. A subagent's message (it has a parent tool call) and an item from
 * before the turn started are not the agent's closing reply. Null when the
 * turn ended on something else, such as a tool call or an interruption.
 */
export function closingReply(items: readonly RawEvent[], turnStartSeq: number): { at: number; text: string } | null {
  for (const event of items) {
    if (event.type !== "item/completed" || Number(event.seq) <= turnStartSeq) continue;
    const data = record(event.data);
    const item = record(data.item);
    if (item.type !== "agentMessage" || data.parentToolCallId !== undefined || item.parentToolCallId !== undefined) continue;
    const body = safeText(item.text, MESSAGE_MAX);
    if (body.trim() === "") continue;
    return { at: eventMs(event.createdAt), text: body };
  }
  return null;
}
