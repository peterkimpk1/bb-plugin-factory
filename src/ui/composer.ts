// The message box under the conversation pane: the one thing the plugin
// sends. What a person types there goes, as their own message, to the thread
// whose conversation is on screen; nothing else in the plugin sends anything.
//
// - A draft belongs to the thread it was typed for. Choosing another agent
//   shows that agent's draft; a draft never moves to another thread.
// - One submit is one send. A draft that is sending cannot be sent again, and
//   each send carries its own key.
// - BB's send takes no idempotency key, so an outcome the plugin cannot know
//   (no answer, or a lost connection) reads as unknown. The draft stays, and
//   the plugin never sends it again by itself. When the index shows the
//   message arrived, the draft clears.
// - A send BB refuses (an archived or deleted thread, a disconnected machine)
//   reads as failed and keeps the draft.
// No JSX here, so node:test can drive it with a fake host.
import { MESSAGE_MAX } from "../events";
import { redact } from "../redact";
import { modelName } from "./format";

export type Delivery = "sent" | "queued";
export type SendMessage = (args: { threadId: string; text: string; key: string }) => Promise<{ delivery: Delivery }>;

export type DraftState =
  | { kind: "editing" }
  | { kind: "sending"; key: string }
  | { kind: "failed"; error: string }
  | { kind: "unknown"; key: string; error: string };

export type Draft = { threadId: string; title: string; text: string; state: DraftState };

/** A message sent from the box, shown as a row until the index has it. */
export type Outgoing = { key: string; threadId: string; text: string; at: number; state: "sending" | Delivery | "unknown" };

/** An indexed message, as far as matching an outgoing one needs. */
export type IndexedMessage = { at: number; fromPeter: boolean; text: string; cut: boolean };

/** A send with no answer after this long reads as unknown. */
export const SEND_TIMEOUT_MS = 30_000;
/** An indexed message this much older than a send cannot be that send. */
const MATCH_SKEW_MS = 2 * 60_000;

/** BB refused the send when it answered with an error; with no answer the outcome is unknown. */
export function sendFailure(error: unknown): { kind: "failed" | "unknown"; message: string } {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error";
  const status = typeof record.status === "number" ? record.status : typeof record.statusCode === "number" ? record.statusCode : null;
  const answered = status !== null || (typeof record.code === "string" && record.code !== "transport_error");
  const transport = error instanceof TypeError || record.name === "AbortError" || /fetch failed|network|timed? ?out|connection/i.test(message);
  return { kind: answered && !transport ? "failed" : "unknown", message };
}

/** How the index stores a message's text, so an outgoing message can be matched to its row. */
function stored(text: string): string {
  return redact(text.slice(0, MESSAGE_MAX + 400)).slice(0, MESSAGE_MAX).replace(/\r\n?/g, "\n").trim();
}
export function sameMessage(outgoing: Pick<Outgoing, "text" | "at">, indexed: IndexedMessage): boolean {
  if (!indexed.fromPeter || indexed.at < outgoing.at - MATCH_SKEW_MS) return false;
  const sent = stored(outgoing.text);
  const seen = indexed.text.replace(/…$/, "").trim();
  return indexed.cut ? sent.startsWith(seen) : sent === seen;
}

const PERMISSION_LABELS: Record<string, string> = {
  full: "Full access",
  "accept-edits": "Accept edits",
  auto: "Auto",
  "workspace-write": "Workspace write",
};

/**
 * Where a message from the box goes, stated beside it: the agent, its model
 * and its permission mode, all from the index. What the index does not know
 * says so; nothing is guessed.
 */
export function sendTarget(agent: { title: string; model: string | null; permission: string | null }): string {
  const model = agent.model === null ? "model unknown" : modelName(agent.model);
  const permission = agent.permission === null ? "permission unknown" : (PERMISSION_LABELS[agent.permission] ?? agent.permission);
  return `Sends to ${agent.title} · ${model} · ${permission}`;
}

export type Composer = ReturnType<typeof createComposer>;

export function createComposer(options: { send: SendMessage; newKey: () => string; now?: () => number; timeoutMs?: number }) {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? SEND_TIMEOUT_MS;
  const drafts = new Map<string, Draft>();
  let outgoing: Outgoing[] = [];
  const listeners = new Set<() => void>();
  let version = 0;
  const emit = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const setDraft = (threadId: string, draft: Draft | null) => {
    if (draft === null || draft.text === "") drafts.delete(threadId);
    else drafts.set(threadId, draft);
  };
  const setOutgoing = (key: string, state: Outgoing["state"] | null) => {
    outgoing = state === null ? outgoing.filter((entry) => entry.key !== key) : outgoing.map((entry) => (entry.key === key ? { ...entry, state } : entry));
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    draft: (threadId: string): Draft | null => drafts.get(threadId) ?? null,
    outgoing: (threadId: string): Outgoing[] => outgoing.filter((entry) => entry.threadId === threadId),

    /** The person typed in the box for `threadId`. The draft keeps the title it was started under. */
    edit(threadId: string, title: string, text: string): void {
      const current = drafts.get(threadId);
      if (current?.state.kind === "sending") return;
      setDraft(threadId, { threadId, title: current?.title ?? title, text, state: current?.state.kind === "unknown" ? current.state : { kind: "editing" } });
      emit();
    },

    /** Sends the draft typed for `threadId` to that thread, once. */
    async submit(threadId: string): Promise<void> {
      const draft = drafts.get(threadId);
      if (draft === undefined || draft.state.kind === "sending") return;
      const text = draft.text.trim();
      if (text === "") return;
      const key = options.newKey();
      drafts.set(threadId, { ...draft, state: { kind: "sending", key } });
      outgoing = [...outgoing.filter((entry) => !(entry.threadId === threadId && entry.state === "unknown")), { key, threadId, text, at: now(), state: "sending" }];
      emit();
      const answer = options.send({ threadId, text, key }).then(
        (reply) => ({ ok: true as const, delivery: reply.delivery }),
        (error: unknown) => ({ ok: false as const, ...sendFailure(error) }),
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), timeoutMs);
      });
      const settle = (result: Awaited<typeof answer> | "late") => {
        const current = drafts.get(threadId);
        // Only this send's own draft state changes; a later edit or send of the same thread is left alone.
        const mine = (current?.state.kind === "sending" || current?.state.kind === "unknown") && current.state.key === key;
        if (result === "late") {
          if (mine) drafts.set(threadId, { ...current!, state: { kind: "unknown", key, error: "BB did not answer in time" } });
          setOutgoing(key, "unknown");
        } else if (result.ok) {
          if (mine) drafts.delete(threadId);
          setOutgoing(key, result.delivery);
        } else if (result.kind === "failed") {
          if (mine) drafts.set(threadId, { ...current!, state: { kind: "failed", error: result.message } });
          setOutgoing(key, null);
        } else {
          if (mine) drafts.set(threadId, { ...current!, state: { kind: "unknown", key, error: result.message } });
          setOutgoing(key, "unknown");
        }
        emit();
      };
      const first = await Promise.race([answer, late]);
      clearTimeout(timer);
      settle(first);
      // An answer after the wait still lands: a late success clears the draft it was for.
      if (first === "late") void answer.then(settle);
    },

    /**
     * The index read `threadId`'s latest messages. An outgoing message it
     * shows is done: its row gives way to the indexed one, and a draft whose
     * outcome was unknown clears, since it did arrive.
     */
    reconcile(threadId: string, indexed: readonly IndexedMessage[]): void {
      let touched = false;
      for (const entry of outgoing) {
        if (entry.threadId !== threadId || entry.state === "sending" || !indexed.some((message) => sameMessage(entry, message))) continue;
        setOutgoing(entry.key, null);
        const draft = drafts.get(threadId);
        if (draft?.state.kind === "unknown" && draft.state.key === entry.key) drafts.delete(threadId);
        touched = true;
      }
      if (touched) emit();
    },
  };
}
