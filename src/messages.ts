// The run page's conversation pane, from the index: each message sent to the
// agent and, for each turn, the agent's closing reply. No tool calls, no
// thinking and no intermediate messages. No model writes anything here: a row
// is the message's own text, its first paragraph clipped to a few lines, with
// what the index kept of the rest behind a click. All pure.
import { MESSAGE_MAX } from "./events";
import type { SlimEvent } from "./model";

/** Rows per page of the pane; Earlier pages back. */
export const ROWS_PAGE = 30;
/** The latest events of a thread read to fill one page. Far more than a page of rows needs. */
export const EVENT_WINDOW = 400;
export const PREVIEW_LINES = 4;
export const PREVIEW_CHARS = 320;

export type Sender = { kind: "peter" | "bb" | "automation" | "thread"; label: string; threadId: string | null };

/** A row's text: `preview` always shows; `text` is everything the index kept. */
export type RowText = {
  preview: string;
  /** The stored text, when it is longer than the preview. */
  text: string | null;
  /** The message is longer than the index keeps; BB has the rest. */
  cut: boolean;
};

export type ConversationRow =
  | ({ kind: "message"; seq: number; at: number; from: Sender } & RowText)
  | ({ kind: "reply"; seq: number; at: number } & RowText)
  /** A finished turn whose closing reply the service has not read yet. */
  | { kind: "reply-pending"; seq: number; at: number }
  /** A turn that failed or was cut off without a closing reply. */
  | { kind: "ended"; seq: number; at: number; outcome: "failed" | "interrupted"; error: string | null }
  /** The turn in progress. */
  | { kind: "working"; seq: number; at: number };

/** What the service knows of a turn's closing reply: its text, or that it has none. */
export type StoredReply = { at: number; text: string | null };

export type Conversation = {
  threadId: string;
  rows: ConversationRow[];
  /** Pass as `before` for the page before this one; null when nothing is earlier. */
  earlier: number | null;
  latest: boolean;
};

/** Turns in a page whose closing reply has not been read: what the service should read next. */
export type MissingReply = { startSeq: number; endSeq: number };

/** BB's own markers at the head of a message; the row's sender label already says who sent it. */
const BB_MARKER = /^\[(?:bb message from thread:[^\]\n]*|bb system)\]\s*/;
const THREAD_MENTION = /@thread:(thr_[A-Za-z0-9]+)(?:#msg=\d+)?/g;

/** A message as a row reads it: no BB marker, and a mentioned thread by its title when the index knows it. */
export function messageBody(text: string, titleOf: (threadId: string) => string | null): string {
  return text.replace(BB_MARKER, "").replace(THREAD_MENTION, (mention: string, threadId: string) => titleOf(threadId) ?? mention);
}

export function clip(raw: string): RowText {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  const paragraph = text.split(/\n\s*\n/, 1)[0] ?? "";
  let preview = paragraph.split("\n").slice(0, PREVIEW_LINES).join("\n");
  if (preview.length > PREVIEW_CHARS) {
    const cutAt = preview.lastIndexOf(" ", PREVIEW_CHARS);
    preview = `${preview.slice(0, cutAt > PREVIEW_CHARS / 2 ? cutAt : PREVIEW_CHARS).trimEnd()}…`;
  }
  const cut = raw.length >= MESSAGE_MAX;
  return { preview, text: preview === text ? null : cut ? `${text}…` : text, cut };
}

export type SenderContext = {
  /** The agent's parent thread, the usual sender of its first message. */
  parentId: string | null;
  titleOf(threadId: string): string | null;
};

export function senderOf(event: Extract<SlimEvent, { type: "request" }>, context: SenderContext): Sender {
  switch (event.requester) {
    case "peter":
      return { kind: "peter", label: "Peter", threadId: null };
    case "system":
    case "notification":
      return { kind: "bb", label: "BB", threadId: null };
    case "automation":
      return { kind: "automation", label: "Automation", threadId: null };
    case "agent": {
      const from = event.senderThreadId ?? context.parentId;
      if (from === null) return { kind: "thread", label: "Another thread", threadId: null };
      if (from === context.parentId) return { kind: "thread", label: "Parent agent", threadId: from };
      return { kind: "thread", label: context.titleOf(from) ?? "Another thread", threadId: from };
    }
  }
}

/**
 * One page of a thread's conversation. `events` are the thread's latest slim
 * events before the page's cursor, in any order; `replies` holds what the
 * service read of each turn's closing reply, by the sequence of the event
 * that ended the turn. `working` says the thread is working now, so an open
 * turn reads as in progress rather than cut off.
 */
export function conversationPage(
  threadId: string,
  events: readonly SlimEvent[],
  replies: ReadonlyMap<number, StoredReply>,
  context: SenderContext & { working: boolean; before: number | null; moreBefore: boolean },
): { conversation: Conversation; missing: MissingReply[] } {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  const rows: ConversationRow[] = [];
  const missing: MissingReply[] = [];
  let open: { seq: number; at: number } | null = null;
  const endTurn = (endSeq: number, at: number, outcome: "completed" | "failed" | "interrupted", error: string | null) => {
    const startSeq = open?.seq ?? 0;
    open = null;
    const reply = replies.get(endSeq);
    if (reply === undefined) {
      rows.push({ kind: "reply-pending", seq: endSeq, at });
      missing.push({ startSeq, endSeq });
    } else if (reply.text !== null) {
      rows.push({ kind: "reply", seq: endSeq, at: reply.at, ...clip(messageBody(reply.text, context.titleOf)) });
    } else if (outcome !== "completed") {
      rows.push({ kind: "ended", seq: endSeq, at, outcome, error });
    }
  };
  for (const event of ordered) {
    if (event.type === "request") {
      if (event.text.trim() === "") continue;
      rows.push({ kind: "message", seq: event.seq, at: event.at, from: senderOf(event, context), ...clip(messageBody(event.text, context.titleOf)) });
    } else if (event.type === "turn-started") {
      if (open !== null) endTurn(event.seq, event.at, "interrupted", null);
      open = { seq: event.seq, at: event.at };
    } else if (event.type === "turn-completed") {
      endTurn(event.seq, event.at, event.outcome, event.error);
    }
  }
  if (open !== null) {
    const turn: { seq: number; at: number } = open;
    if (context.working) rows.push({ kind: "working", seq: turn.seq, at: turn.at });
    else rows.push({ kind: "ended", seq: turn.seq, at: turn.at, outcome: "interrupted", error: null });
  }
  const kept = rows.slice(-ROWS_PAGE);
  const earlier = kept.length > 0 && (rows.length > kept.length || context.moreBefore) ? kept[0]!.seq : null;
  const keptSeqs = new Set(kept.map((row) => row.seq));
  return {
    conversation: { threadId, rows: kept, earlier, latest: context.before === null },
    missing: missing.filter((turn) => keptSeqs.has(turn.endSeq)),
  };
}
