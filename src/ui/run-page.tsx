// The run page: the selected agent's conversation in BB's own thread view on
// the left, and beside it the run's timeline, agents, artifacts and metadata.
// The timeline draws from the background index first; the conversation mounts
// after that, in its own pane (see conversation.ts).
import { Suspense, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "./icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { RUN_STATUS_LABELS } from "../model";
import type { AgentRow, RunDetail } from "../contract";
import { ago, dateTime, duration, modelName, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { ColumnChip, EmptyState, PrChip, Spinner, StarterTile, StatusGlyph, Tabs, UnavailableNote } from "./parts";
import { ConversationBoundary, useConversationMount } from "./conversation";
import { TimelineView } from "./timeline-view";

type Tab = "timeline" | "agents" | "artifacts" | "metadata" | "conversation";

export function RunPage({ rootId, threadId }: { rootId: string; threadId: string | null }) {
  const host = useHost();
  const now = useNow();
  const [until, setUntil] = useState<number | null>(null);
  const { data, error, loading } = useLoad(() => host.runDetail(rootId, { until, threadId }), [rootId, until, threadId]);
  const [tab, setTab] = useState<Tab>("timeline");
  const selected = threadId ?? rootId;
  const select = (next: string) => host.go({ page: "run", rootId, threadId: next === rootId ? null : next });

  if (data === undefined) {
    return loading ? <Spinner label="Reading the run" /> : <EmptyState icon="CloudOff" title="The run could not be read">{error}</EmptyState>;
  }
  if (data === null) {
    return (
      <EmptyState icon="SearchX" title="No such run">
        It may be older than the indexed window, or its threads were deleted.
      </EmptyState>
    );
  }
  const { summary } = data;
  const agent = data.agents.find((entry) => entry.threadId === selected) ?? data.agents[0]!;
  const tabs: { value: Tab; label: string; count?: number }[] = [
    { value: "timeline", label: "Timeline" },
    { value: "agents", label: "Agents", count: data.agents.length },
    { value: "artifacts", label: "Artifacts", count: data.artifacts.prs.length + data.artifacts.receipts.length + data.artifacts.screenshots.length },
    { value: "metadata", label: "Metadata" },
  ];
  const panel = (
    <>
      {tab === "timeline" || tab === "agents" ? <WindowBar detail={data} loading={loading} onPage={setUntil} /> : null}
      {tab === "timeline" ? <TimelineView detail={data} selectedThreadId={agent.threadId} onSelectThread={select} /> : null}
      {tab === "agents" ? <AgentsTab agents={data.agents} quiet={data.window.quietAgents} selected={agent.threadId} onSelect={select} now={now} /> : null}
      {tab === "artifacts" ? <ArtifactsTab detail={data} /> : null}
      {tab === "metadata" ? <MetadataTab detail={data} /> : null}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="space-y-1 border-b border-border px-4 py-3">
        <nav className="flex items-center gap-1 text-xs text-muted-foreground" aria-label="Breadcrumb">
          <button type="button" className="cursor-pointer hover:text-foreground hover:underline" onClick={() => host.go({ page: "runs" })}>
            Runs
          </button>
          <Icon name="ChevronRight" className="size-3" aria-hidden />
          {summary.partOf === null ? null : (
            <>
              <button
                type="button"
                className="min-w-0 max-w-64 cursor-pointer truncate hover:text-foreground hover:underline"
                onClick={() => host.go({ page: "run", rootId: summary.partOf!.rootId, threadId: null })}
              >
                {summary.partOf.title}
              </button>
              <Icon name="ChevronRight" className="size-3 shrink-0" aria-hidden />
            </>
          )}
          <span className="truncate">{summary.taskKey ?? summary.rootId}</span>
        </nav>
        <div className="flex min-w-0 items-center gap-2">
          <StatusGlyph status={summary.status} />
          <h1 className="min-w-0 truncate text-lg font-medium">{summary.title}</h1>
          {summary.pr === null ? null : <PrChip pr={summary.pr} />}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span className={cn(summary.status === "waiting" ? "text-amber-700 dark:text-amber-300" : null)}>
            {RUN_STATUS_LABELS[summary.status]}
            {summary.statusReason === null ? "" : `: ${summary.statusReason}`}
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            <StarterTile starter={summary.starter} /> {summary.starter.label}, <span title={dateTime(summary.startedAt)}>{ago(summary.startedAt, now)}</span>
          </span>
          <span aria-hidden>·</span>
          <span>{[summary.projectName, summary.hostLabel].filter(Boolean).join(" · ")}</span>
        </div>
      </header>

      {/* Wide: conversation beside the panel. Narrow: the conversation is one more tab. */}
      <div className="hidden min-h-0 flex-1 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(400px,40%)]">
        <section className="flex min-h-0 flex-col border-r border-border">
          <AgentBar agents={data.agents} agent={agent} onSelect={select} onOpen={() => host.openThread(agent.threadId)} />
          <div className="min-h-0 flex-1">
            <ConversationPane threadId={agent.threadId} />
          </div>
        </section>
        <section className="flex min-h-0 flex-col">
          <Tabs value={tab === "conversation" ? "timeline" : tab} tabs={tabs} onChange={setTab} className="px-4" />
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <div className="pt-2">
              <UnavailableNote names={data.unavailable} />
            </div>
            {panel}
          </div>
        </section>
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:hidden">
        <Tabs value={tab} tabs={[{ value: "conversation", label: "Conversation" }, ...tabs]} onChange={setTab} className="overflow-x-auto px-4" />
        {tab === "conversation" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <AgentBar agents={data.agents} agent={agent} onSelect={select} onOpen={() => host.openThread(agent.threadId)} />
            <div className="min-h-0 flex-1">
              <ConversationPane threadId={agent.threadId} />
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{panel}</div>
        )}
      </div>
    </div>
  );
}

/**
 * The selected agent's conversation, in BB's own thread view. It mounts after
 * the page's first paint and only while on screen, one thread at a time, and
 * a failure or a slow load stays inside this pane.
 */
function ConversationPane({ threadId }: { threadId: string }) {
  const host = useHost();
  const pane = useRef<HTMLDivElement>(null);
  const mounted = useConversationMount(threadId, pane);
  const loading = <PaneNote icon="LoaderCircle" spin>Loading the conversation</PaneNote>;
  return (
    <div ref={pane} className="h-full min-h-0" data-conversation={mounted === null ? "deferred" : "mounted"}>
      {mounted === null ? (
        loading
      ) : (
        <ConversationBoundary
          key={mounted}
          fallback={(error, retry) => (
            <PaneNote icon="CloudOff" action={<Button size="sm" variant="outline" onClick={retry}>Try again</Button>}>
              The conversation could not load: {error.message || "unknown error"}. The timeline is unaffected.
            </PaneNote>
          )}
        >
          <Suspense fallback={loading}>
            <host.ThreadView threadId={mounted} />
          </Suspense>
        </ConversationBoundary>
      )}
    </div>
  );
}

function PaneNote({ icon, spin = false, action, children }: { icon: IconName; spin?: boolean; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground" role="status">
      <Icon name={icon} className={cn("size-5", spin ? "animate-spin" : null)} aria-hidden />
      <p className="max-w-sm">{children}</p>
      {action}
    </div>
  );
}

/** Which agent's conversation shows: a control with its list in a popover on it. */
function AgentBar({ agents, agent, onSelect, onOpen }: { agents: AgentRow[]; agent: AgentRow; onSelect: (threadId: string) => void; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-2 border-b border-border px-3 py-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className="inline-flex h-8 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active" aria-label="Choose the agent to show">
          <ColumnChip column={agent.column} />
          <span className="truncate">{agent.title}</span>
          <Icon name="ChevronsUpDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </PopoverTrigger>
        <PopoverContent className="max-h-96 w-[28rem] overflow-y-auto p-1" role="listbox" aria-label="Agents in this run">
          {agents.map((entry) => (
            <button
              key={entry.threadId}
              type="button"
              role="option"
              aria-selected={entry.threadId === agent.threadId}
              onClick={() => {
                onSelect(entry.threadId);
                setOpen(false);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-2 text-left text-sm hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
              style={{ paddingLeft: 8 + Math.min(entry.depth, 4) * 14 }}
            >
              <Icon name="Check" className={cn("size-4 shrink-0", entry.threadId === agent.threadId ? "opacity-100" : "opacity-0")} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              <ColumnChip column={entry.column} />
            </button>
          ))}
        </PopoverContent>
      </Popover>
      <span className="ml-auto hidden shrink-0 font-mono text-xs text-muted-foreground xl:inline">{modelName(agent.model)}</span>
      <Button size="sm" variant="ghost" onClick={onOpen}>
        <Icon name="ExternalLink" aria-hidden />
        Open thread
      </Button>
    </div>
  );
}

const THREAD_ICON: Record<string, { name: IconName; className: string }> = {
  active: { name: "LoaderCircle", className: "text-sky-600 dark:text-sky-400 animate-spin [animation-duration:2.4s]" },
  pending: { name: "LoaderCircle", className: "text-sky-600 dark:text-sky-400" },
  starting: { name: "LoaderCircle", className: "text-sky-600 dark:text-sky-400" },
  error: { name: "CircleX", className: "text-destructive" },
  idle: { name: "Circle", className: "text-muted-foreground" },
};

/**
 * Which span the timeline and agents show. A run page holds at most a day and
 * a fixed number of blocks, so a weeks-long coordinator opens as fast as a
 * small run; Earlier pages back a span at a time.
 */
function WindowBar({ detail, loading, onPage }: { detail: RunDetail; loading: boolean; onPage: (until: number | null) => void }) {
  const { window } = detail;
  const endsNow = window.latest && detail.now - window.until < 60_000;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs text-muted-foreground">
      <span className="min-w-0">
        {dateTime(window.since)} to {endsNow ? "now" : dateTime(window.until)}
        {window.clipped > 0 ? `, the latest ${plural(detail.blocks.length, "block")}` : ""}
      </span>
      <span className="ml-auto flex items-center gap-1">
        {window.latest ? null : (
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => onPage(null)}>
            Latest
          </Button>
        )}
        {window.earlier === null ? null : (
          <Button size="sm" variant="outline" disabled={loading} onClick={() => onPage(window.earlier)}>
            <Icon name="History" aria-hidden />
            Earlier
          </Button>
        )}
      </span>
    </div>
  );
}

function AgentsTab({ agents, quiet, selected, onSelect, now }: { agents: AgentRow[]; quiet: number; selected: string; onSelect: (threadId: string) => void; now: number }) {
  return (
    <>
    {quiet > 0 ? <p className="pb-1 text-xs text-muted-foreground">{plural(quiet, "more agent")} had no turn in this span.</p> : null}
    <ul className="divide-y divide-border">
      {agents.map((agent) => {
        const icon: { name: IconName; className: string } = agent.waiting !== null ? { name: "Hand", className: "text-amber-600 dark:text-amber-400" } : (THREAD_ICON[agent.status] ?? THREAD_ICON.idle!);
        return (
          <li key={agent.threadId}>
            <button
              type="button"
              onClick={() => onSelect(agent.threadId)}
              className={cn("grid w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 py-2.5 text-left hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none", agent.threadId === selected ? "bg-state-active" : null)}
              style={{ paddingLeft: 4 + Math.min(agent.depth, 4) * 14 }}
            >
              <Icon name={icon.name} className={cn("mt-0.5 size-4", icon.className)} aria-hidden />
              <span className="min-w-0 space-y-1 pr-2">
                <span className="block truncate text-sm">{agent.title}</span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <ColumnChip column={agent.column} />
                  <span className="font-mono">{modelName(agent.model)}{agent.reasoning === null ? "" : ` · ${agent.reasoning}`}</span>
                  <span>{plural(agent.turns, "turn")}, worked {duration(agent.workedMs)}</span>
                  <span>last active {ago(agent.lastActiveAt, now)}</span>
                  {agent.waiting === null ? null : <span className="text-amber-700 dark:text-amber-300">Waiting on Peter: {agent.waiting.toLowerCase()}</span>}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
    </>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="space-y-2 pt-4">
      <h2 className="flex items-baseline gap-2 text-sm font-medium">
        {title} <span className="font-mono text-xs text-muted-foreground">{count}</span>
      </h2>
      {children}
    </section>
  );
}

function ArtifactsTab({ detail }: { detail: RunDetail }) {
  const host = useHost();
  const { prs, receipts, screenshots } = detail.artifacts;
  return (
    <div>
      <Section title="Pull requests" count={prs.length}>
        {prs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pull request on this run's branches.</p>
        ) : (
          <ul className="space-y-1">
            {prs.map((pr) => (
              <li key={pr.number}>
                <button type="button" onClick={() => host.openUrl(pr.url)} className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-left text-sm hover:bg-state-hover">
                  <PrChip pr={pr} />
                  <span className="min-w-0 flex-1 truncate">{pr.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{pr.inMergeQueue ? "In the merge queue" : pr.state === "draft" ? "Draft" : pr.state === "open" ? "Open" : pr.state === "merged" ? "Merged" : "Closed"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Verification receipts" count={receipts.length}>
        {receipts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No verification command ran in this run's worktrees.</p>
        ) : (
          <ul className="space-y-2">
            {receipts.map((receipt) => (
              <li key={receipt.sessionId} className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 text-sm">
                <Icon
                  name={receipt.failed > 0 ? "CircleX" : receipt.running > 0 ? "LoaderCircle" : "CircleCheck"}
                  className={cn("mt-0.5 size-4", receipt.failed > 0 ? "text-destructive" : receipt.running > 0 ? "text-sky-600 dark:text-sky-400" : "text-emerald-600 dark:text-emerald-400")}
                  aria-hidden
                />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono">{receipt.headSha.slice(0, 7)}</span>
                    <span>
                      {receipt.passed} passed{receipt.failed > 0 ? `, ${receipt.failed} failed` : ""}
                      {receipt.running > 0 ? `, ${receipt.running} running` : ""}
                      {receipt.other > 0 ? `, ${receipt.other} other` : ""}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {receipt.sessionStatus}
                      {receipt.superseded && receipt.sessionStatus !== "superseded" ? ", superseded" : ""} · {dateTime(receipt.startedAt)}
                    </span>
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{receipt.requirements.join(", ")}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Screenshots" count={screenshots.length}>
        {screenshots.length === 0 ? (
          <p className="text-sm text-muted-foreground">{detail.tasksPending ? "Reading this run's tasks…" : "No images on this run's tasks."}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {screenshots.map((shot) => (
              <li key={shot.id}>
                <a href={shot.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md border border-border hover:border-foreground/40">
                  <img src={shot.url} alt={shot.fileName} loading="lazy" className="aspect-video w-full bg-muted object-cover object-top" />
                  <span className="block truncate px-2 py-1 text-xs text-muted-foreground">
                    <span className="font-mono">{shot.taskKey}</span> · {shot.fileName}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function MetadataTab({ detail }: { detail: RunDetail }) {
  return (
    <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-2 pt-4 text-sm">
      {detail.metadata.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className={cn("break-words", row.mono ? "font-mono text-xs leading-5" : null)}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
