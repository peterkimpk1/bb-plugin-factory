// The run page's conversation pane: the selected agent's conversation as a
// plain list, served from the index with the rest of the page. Each message
// sent to the agent and each turn's closing reply, oldest to newest, with
// Earlier to page back. Text is shown as text, never as HTML. Under it, the
// message box: the one place the plugin sends anything (see composer.ts).
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentRow, RunDetail } from "../contract";
import { createComposer, sendTarget, type Composer, type Draft, type Outgoing } from "./composer";
import { clock, dateTime } from "./format";
import { useHost, type FactoryHost } from "./host";
import { Icon } from "./icon";

type Conversation = NonNullable<RunDetail["conversation"]>;
type Row = Conversation["rows"][number];

const composers = new WeakMap<FactoryHost, Composer>();
/** One composer per host, so a draft outlives a change of agent or of run. */
function useComposer(): Composer {
  const host = useHost();
  let composer = composers.get(host);
  if (composer === undefined) {
    composer = createComposer({ send: host.sendMessage, newKey: () => crypto.randomUUID() });
    composers.set(host, composer);
  }
  return composer;
}

const when = (at: number, now: number) => (now - at < 20 * 60 * 60_000 ? clock(at) : dateTime(at));

export function SummaryPane({ conversation, agent, now, loading, onPage }: { conversation: Conversation | null; agent: AgentRow; now: number; loading: boolean; onPage: (before: number | null) => void }) {
  const composer = useComposer();
  useSyncExternalStore(composer.subscribe, composer.version);
  const outgoing = composer.outgoing(agent.threadId);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const rows = conversation?.threadId === agent.threadId ? conversation.rows : [];

  // The index shows a sent message: its row replaces the outgoing one.
  useEffect(() => {
    if (conversation === null || !conversation.latest) return;
    composer.reconcile(
      conversation.threadId,
      conversation.rows.flatMap((row) => (row.kind === "message" ? [{ at: row.at, fromPeter: row.from.kind === "peter", text: row.text ?? row.preview, cut: row.cut }] : [])),
    );
  }, [composer, conversation]);

  // Opens at the newest row, and stays there as rows arrive unless the reader scrolled up.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && pinned.current && conversation?.latest !== false) element.scrollTop = element.scrollHeight;
  }, [rows.length, outgoing.length, agent.threadId, conversation?.latest]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-conversation="summary">
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        }}
      >
        {conversation === null ? null : (
          <div className="flex items-center justify-center gap-1 pb-2">
            {conversation.earlier === null ? null : (
              <Button size="sm" variant="outline" disabled={loading} onClick={() => onPage(conversation.earlier)}>
                <Icon name="History" aria-hidden />
                Earlier
              </Button>
            )}
            {conversation.latest ? null : (
              <Button size="sm" variant="ghost" disabled={loading} onClick={() => onPage(null)}>
                Latest
              </Button>
            )}
          </div>
        )}
        {rows.length === 0 && outgoing.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{conversation === null ? "This agent is not part of this run." : "No messages to this agent are indexed yet."}</p>
        ) : null}
        <ol className="space-y-3">
          {rows.map((row) => (
            <ConversationLine key={`${row.kind}:${row.seq}`} row={row} now={now} />
          ))}
          {conversation?.latest === false ? null : outgoing.map((entry) => <OutgoingLine key={entry.key} entry={entry} now={now} />)}
        </ol>
      </div>
      <MessageBox composer={composer} agent={agent} />
    </div>
  );
}

function Label({ children }: { children: string }) {
  return <div className="mb-0.5 text-xs text-muted-foreground">{children}</div>;
}

function Body({ preview, text }: { preview: string; text: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-sm">
      <p className="whitespace-pre-wrap break-words">{open && text !== null ? text : preview}</p>
      {text === null ? null : (
        <button type="button" className="mt-1 cursor-pointer text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

const ConversationLine = memo(function ConversationLine({ row, now }: { row: Row; now: number }) {
  switch (row.kind) {
    case "message":
      return (
        <li className="ml-auto max-w-[85%] rounded-lg bg-muted px-3 py-2" data-row="message">
          <Label>{`${row.from.label} · ${when(row.at, now)}`}</Label>
          <Body preview={row.preview} text={row.text} />
        </li>
      );
    case "reply":
      return (
        <li className="max-w-[85%]" data-row="reply">
          <Label>{`Agent · ${when(row.at, now)}`}</Label>
          <Body preview={row.preview} text={row.text} />
        </li>
      );
    case "reply-pending":
      return (
        <li className="text-xs text-muted-foreground" data-row="reply-pending">
          Reply at {when(row.at, now)} not read yet
        </li>
      );
    case "ended":
      return (
        <li className="flex items-start gap-1.5 text-xs text-muted-foreground" data-row="ended">
          <Icon name={row.outcome === "failed" ? "CircleX" : "Ban"} className={cn("mt-px size-3.5 shrink-0", row.outcome === "failed" ? "text-destructive" : null)} aria-hidden />
          <span className="min-w-0 break-words">
            {row.outcome === "failed" ? "The turn failed" : "The turn was interrupted"} at {when(row.at, now)}
            {row.error === null ? "" : `: ${row.error}`}
          </span>
        </li>
      );
    case "working":
      return (
        <li className="flex items-center gap-1.5 text-xs text-muted-foreground" data-row="working">
          <Icon name="LoaderCircle" className="size-3.5 animate-spin text-sky-600 [animation-duration:2.4s] dark:text-sky-400" aria-hidden />
          Working since {when(row.at, now)}
        </li>
      );
  }
});

const OUTGOING: Record<Outgoing["state"], string> = {
  sending: "Sending",
  sent: "Sent",
  queued: "Queued: BB delivers it when the agent's turn ends",
  unknown: "Not known whether it arrived",
};

function OutgoingLine({ entry, now }: { entry: Outgoing; now: number }) {
  return (
    <li className={cn("ml-auto max-w-[85%] rounded-lg border border-dashed border-border px-3 py-2", entry.state === "unknown" ? "border-amber-500/60" : null)} data-row="outgoing" data-state={entry.state}>
      <Label>{`You · ${when(entry.at, now)} · ${OUTGOING[entry.state]}`}</Label>
      <p className="whitespace-pre-wrap break-words text-sm">{entry.text}</p>
    </li>
  );
}

function draftNote(draft: Draft | null): { tone: "error" | "warn"; text: string } | null {
  if (draft?.state.kind === "failed") return { tone: "error", text: `Not sent: ${draft.state.error}. Your draft is kept.` };
  if (draft?.state.kind === "unknown") {
    return { tone: "warn", text: `Not known whether it arrived (${draft.state.error}). It is not sent again by itself; it clears here if it shows up above. Check Open thread before sending it again.` };
  }
  return null;
}

/** The message box. Its draft belongs to the agent it was typed for, named beside it. */
function MessageBox({ composer, agent }: { composer: Composer; agent: AgentRow }) {
  const draft = composer.draft(agent.threadId);
  const sending = draft?.state.kind === "sending";
  const text = draft?.text ?? "";
  const note = draftNote(draft);
  // The draft's thread is always the agent on screen; its title is the one it was typed under.
  const target = sendTarget({ ...agent, title: draft?.title ?? agent.title });
  const submit = () => void composer.submit(agent.threadId);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };
  return (
    <div className="shrink-0 border-t border-border p-3">
      <p className="mb-1.5 break-words text-xs text-muted-foreground" data-target={agent.threadId}>
        {target}
      </p>
      <div className="flex items-end gap-2 rounded-lg border border-border px-3 py-2 focus-within:ring-1 focus-within:ring-ring">
        <textarea
          aria-label={`Message to ${draft?.title ?? agent.title}`}
          className="max-h-40 min-h-6 flex-1 resize-none bg-transparent font-sans text-sm outline-none placeholder:text-muted-foreground disabled:opacity-60"
          placeholder="Message this agent…"
          rows={Math.min(6, Math.max(1, text.split("\n").length))}
          value={text}
          disabled={sending}
          onChange={(event) => composer.edit(agent.threadId, agent.title, event.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button size="icon" className="size-7 shrink-0" disabled={sending || text.trim() === ""} onClick={submit} aria-label="Send">
          <Icon name={sending ? "LoaderCircle" : "ArrowUp"} className={sending ? "animate-spin" : undefined} aria-hidden />
        </Button>
      </div>
      {note === null ? null : (
        <p role="status" className={cn("mt-1.5 text-xs", note.tone === "error" ? "text-destructive" : "text-amber-700 dark:text-amber-300")}>
          {note.text}
        </p>
      )}
    </div>
  );
}
