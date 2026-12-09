// The run page: the selected agent's conversation on the left, as a plain
// list from the index with a message box under it (summary-pane.tsx), and
// beside it the run's timeline, agents, artifacts and metadata. Everything on
// the page comes from one read of the background index.
import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "./icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { RUN_STATUS_LABELS } from "../model";
import type { AgentRow, PrRef, RunDetail } from "../contract";
import { ago, dateTime, duration, modelName, plural } from "./format";
import { seatLine, slimLine, starterName, statusLine } from "./glance";
import { runsRoute, useHost, useLoad, useNow } from "./host";
import { ColumnChip, EmptyState, PrChip, PrLink, Spinner, StarterTile, StatusGlyph, Tabs, UnavailableNote } from "./parts";
import type { RunSummary } from "../contract";
import { SummaryPane } from "./summary-pane";
import { mergeSpans } from "../timeline";
import { TimelineView } from "./timeline-view";

type Tab = "timeline" | "agents" | "artifacts" | "metadata" | "conversation";

/** Tailwind's lg: the wide layout puts the conversation beside the panel. */
const WIDE = "(min-width: 64rem)";
const onWidthChange = (listener: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
/** Which layout the window has room for. The page draws that one only: its timeline is most of a render. */
function useWide(): boolean {
  return useSyncExternalStore(onWidthChange, () => window.matchMedia(WIDE).matches, () => true);
}

export function RunPage({ rootId, threadId }: { rootId: string; threadId: string | null }) {
  const host = useHost();
  const now = useNow();
  const [until, setUntil] = useState<number | null>(null);
  const selected = threadId ?? rootId;
  // The conversation's page belongs to one agent; choosing another opens at its latest.
  const [page, setPage] = useState<{ threadId: string; before: number | null }>({ threadId: selected, before: null });
  const before = page.threadId === selected ? page.before : null;
  const { data, error, loading } = useLoad(`run_detail:${rootId}:${until}:${threadId}:${before}`, () => host.runDetail(rootId, { until, threadId, before }));
  const [tab, setTab] = useState<Tab>("timeline");
  const wide = useWide();
  const select = useCallback((next: string) => host.go({ page: "run", rootId, threadId: next === rootId ? null : next }), [host, rootId]);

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
  // The timeline scrolls in its own area and loads earlier spans in place; its spans belong to this run and this end.
  const timeline = (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">
      <UnavailableNote names={data.unavailable} />
      <TimelineTab key={`${rootId}:${until ?? "latest"}`} detail={data} threadId={threadId} loading={loading} onLatest={() => setUntil(null)} selectedThreadId={agent.threadId} onSelectThread={select} />
    </div>
  );
  const panel = (
    <>
      {tab === "agents" ? <WindowBar detail={data} loading={loading} onPage={setUntil} /> : null}
      {tab === "agents" ? <AgentsTab agents={data.agents} quiet={data.window.quietAgents} selected={agent.threadId} onSelect={select} now={now} /> : null}
      {tab === "artifacts" ? <ArtifactsTab detail={data} /> : null}
      {tab === "metadata" ? <MetadataTab detail={data} /> : null}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="space-y-2 border-b border-border px-4 py-3">
        <nav className="flex items-center gap-1 text-xs text-muted-foreground" aria-label="Breadcrumb">
          <button type="button" className="cursor-pointer hover:text-foreground hover:underline" onClick={() => host.go(runsRoute())}>
            Runs
          </button>
          <Icon name="ChevronRight" className="size-3" aria-hidden />
          <span className="truncate">{summary.taskKey ?? summary.rootId}</span>
        </nav>
        <div className="grid grid-cols-[16px_minmax(0,1fr)] items-center gap-x-3">
          {summary.workItems === null ? <StatusGlyph status={summary.status} /> : <Icon name="Layers" className="size-4 text-muted-foreground" aria-label="Standing coordinator" />}
          <h1 className="min-w-0 truncate text-lg font-medium">{summary.title}</h1>
          <p className={cn("col-start-2 truncate text-xs", summary.status === "waiting" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
            {summary.workItems !== null ? `Standing coordinator · ${plural(summary.workItems, "work item")} · started by ${starterName(summary)}` : slimLine(summary, now)}
          </p>
        </div>
        <RunFacts summary={summary} now={now} />
      </header>

      {/* Wide: conversation beside the panel. Narrow: the conversation is one more tab. */}
      {wide ? (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(400px,40%)]">
          <section className="flex min-h-0 flex-col border-r border-border">
            <AgentBar agents={data.agents} agent={agent} onSelect={select} onOpen={() => host.openThread(agent.threadId)} />
            <div className="min-h-0 flex-1">
              <SummaryPane conversation={data.conversation} agent={agent} now={now} loading={loading} onPage={(next) => setPage({ threadId: agent.threadId, before: next })} />
            </div>
          </section>
          <section className="flex min-h-0 flex-col">
            <Tabs value={tab === "conversation" ? "timeline" : tab} tabs={tabs} onChange={setTab} className="px-4" />
            {tab === "timeline" || tab === "conversation" ? (
              timeline
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                <div className="pt-2">
                  <UnavailableNote names={data.unavailable} />
                </div>
                {panel}
              </div>
            )}
          </section>
        </div>
        ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Tabs value={tab} tabs={[{ value: "conversation", label: "Conversation" }, ...tabs]} onChange={setTab} className="overflow-x-auto px-4" />
          {tab === "conversation" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <AgentBar agents={data.agents} agent={agent} onSelect={select} onOpen={() => host.openThread(agent.threadId)} />
              <div className="min-h-0 flex-1">
                <SummaryPane conversation={data.conversation} agent={agent} now={now} loading={loading} onPage={(next) => setPage({ threadId: agent.threadId, before: next })} />
              </div>
            </div>
          ) : tab === "timeline" ? (
            timeline
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{panel}</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * What the Runs row left out (NM-3477), under the run's title: why it stands
 * where it does, who started it and when, its pull request with its checks,
 * branch, task, machine, agents and models, and the coordinator it is part of.
 */
function RunFacts({ summary, now }: { summary: RunSummary; now: number }) {
  const host = useHost();
  const why = summary.workItems !== null ? null : statusLine(summary, now);
  const where = [summary.projectName, summary.hostLabel].filter(Boolean).join(" · ");
  const facts: { icon: IconName; label: string; value: ReactNode }[] = [
    { icon: "CircleHelp", label: "Why", value: why ?? <span className="text-muted-foreground">{RUN_STATUS_LABELS[summary.status]}</span> },
    {
      icon: "User",
      label: "Started by",
      value: (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <StarterTile starter={summary.starter} />
          <span className="truncate" title={`Started ${dateTime(summary.startedAt)}`}>
            {summary.requestedBy === null
              ? summary.starter.label
              : summary.requestedBy.name === null
                ? "A Discord user (the Discord plugin could not say who)"
                : `${summary.requestedBy.name} from Discord`}
          </span>
        </span>
      ),
    },
    {
      icon: "GitPullRequest",
      label: "Pull request",
      value:
        summary.pr === null ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <span className="inline-flex min-w-0 items-center gap-2">
            <PrChip pr={summary.pr} onPlainClick={() => host.openUrl(summary.pr!.url)} />
            <span>{summary.pr.inMergeQueue ? "In the merge queue" : PR_STATE_LABEL[summary.pr.state]}</span>
            {summary.pr.checks === null || summary.pr.checks.total === 0 ? null : (
              <span className={cn("truncate text-xs", summary.pr.checks.failed > 0 ? "text-destructive" : "text-muted-foreground")}>{checksLabel(summary.pr.checks)}</span>
            )}
          </span>
        ),
    },
    { icon: "GitBranch", label: "Branch", value: summary.branch === null ? <span className="text-muted-foreground">None</span> : <span className="font-mono text-xs" title={summary.branch}>{summary.branch}</span> },
    { icon: "Tag", label: "Task", value: summary.taskKey === null ? <span className="text-muted-foreground">None</span> : <span className="font-mono text-xs">{summary.taskKey}</span> },
    { icon: "Monitor", label: "Machine", value: where === "" ? <span className="text-muted-foreground">Unknown</span> : where },
    { icon: "Bot", label: "Agents", value: <span title={seatLine(summary)}>{`${seatLine(summary)}${summary.reviewRounds === 0 ? "" : ` · ${plural(summary.reviewRounds, "review round")}`}`}</span> },
    {
      icon: "Layers",
      label: "Part of",
      value:
        summary.partOf === null ? (
          <span className="text-muted-foreground">{summary.workItems === null ? "No coordinator" : "This is a standing coordinator"}</span>
        ) : (
          <button type="button" className="cursor-pointer truncate text-left underline-offset-4 hover:underline" onClick={() => host.go({ page: "run", rootId: summary.partOf!.rootId, threadId: null })}>
            {summary.partOf.title}
          </button>
        ),
    },
  ];
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3" aria-label="Run details">
      {facts.map((fact) => (
        <div key={fact.label} className="grid min-w-0 grid-cols-[16px_76px_minmax(0,1fr)] items-start gap-x-2 text-sm">
          <Icon name={fact.icon} className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
          <dt className="pt-px text-xs leading-5 text-muted-foreground">{fact.label}</dt>
          <dd className="min-w-0 truncate leading-5">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const PR_STATE_LABEL: Record<PrRef["state"], string> = { draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" };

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
 * The timeline tab: the page's span, and the spans before it loaded in place
 * as the reader scrolls up (or presses Earlier). Only this tab holds them; a
 * new run or a new end starts it afresh.
 */
function TimelineTab({
  detail,
  threadId,
  loading,
  onLatest,
  selectedThreadId,
  onSelectThread,
}: {
  detail: RunDetail;
  threadId: string | null;
  loading: boolean;
  onLatest: () => void;
  selectedThreadId: string;
  onSelectThread: (threadId: string) => void;
}) {
  const host = useHost();
  const [older, setOlder] = useState<RunDetail[]>([]);
  const [state, setState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const busy = useRef(false);
  const earliest = older.at(-1) ?? detail;
  const merged = useMemo(() => mergeSpans([detail, ...older]), [detail, older]);
  const next = earliest.window.earlier;
  const load = useCallback(() => {
    if (busy.current || next === null) return;
    busy.current = true;
    setState({ loading: true, error: null });
    host.runDetail(detail.summary.rootId, { until: next, threadId, before: null }).then(
      (span) => {
        busy.current = false;
        if (span !== null) setOlder((list) => [...list, span]);
        setState({ loading: false, error: null });
      },
      (cause: unknown) => {
        busy.current = false;
        setState({ loading: false, error: cause instanceof Error ? cause.message : String(cause) });
      },
    );
  }, [host, detail.summary.rootId, next, threadId]);
  const { window } = detail;
  const endsNow = window.latest && detail.now - window.until < 60_000;
  return (
    <>
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs text-muted-foreground">
        <span className="min-w-0">
          {dateTime(earliest.window.since)} to {endsNow ? "now" : dateTime(window.until)}
          {older.length === 0 && window.clipped > 0 ? `, the latest ${plural(detail.blocks.length, "block")}` : ""}
        </span>
        <span className="ml-auto flex items-center gap-1">
          {window.latest ? null : (
            <Button size="sm" variant="ghost" disabled={loading} onClick={onLatest}>
              Latest
            </Button>
          )}
        </span>
      </div>
      <TimelineView
        detail={detail}
        blocks={merged.blocks}
        gaps={merged.gaps}
        earlier={{ available: next !== null, loading: state.loading, error: state.error, load }}
        selectedThreadId={selectedThreadId}
        onSelectThread={onSelectThread}
      />
    </>
  );
}

/**
 * Which span the Agents tab shows. A run page holds at most a day and a fixed
 * number of blocks, so a weeks-long coordinator opens as fast as a small run;
 * Earlier pages back a span at a time.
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
                  {agent.waiting === null ? null : <span className="text-amber-700 dark:text-amber-300">Waiting on you: {agent.waiting.toLowerCase()}</span>}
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
                <PrLink block pr={pr} onPlainClick={() => host.openUrl(pr.url)} className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                  <Icon name={pr.state === "merged" ? "GitMerge" : "GitPullRequest"} className={cn("size-4 shrink-0", pr.state === "merged" ? "text-violet-700 dark:text-violet-300" : "text-muted-foreground")} aria-hidden />
                  <span className="shrink-0 font-mono text-xs">#{pr.number}</span>
                  <span className="min-w-0 flex-1 truncate">{pr.title}</span>
                  {pr.checks === null || pr.checks.total === 0 ? null : (
                    <span className={cn("shrink-0 text-xs", pr.checks.failed > 0 ? "text-destructive" : "text-muted-foreground")} title="Hosted checks on GitHub">
                      {checksLabel(pr.checks)}
                    </span>
                  )}
                  <span className="shrink-0 text-xs text-muted-foreground">{pr.inMergeQueue ? "In the merge queue" : pr.state === "draft" ? "Draft" : pr.state === "open" ? "Open" : pr.state === "merged" ? "Merged" : "Closed"}</span>
                </PrLink>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Verification receipts" count={receipts.length}>
        {receipts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No verification command ran in this run's worktrees or on its pull requests' commits.</p>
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
                      {receipt.hostLabel === null ? "" : ` · on ${receipt.hostLabel}`}
                      {receipt.matchedBy === "head" ? " · matched by commit" : ""}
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

/** "7 passed, 1 failed, 1 pending" of a pull request's hosted checks. */
function checksLabel(checks: NonNullable<PrRef["checks"]>): string {
  return [`${checks.passed} passed`, checks.failed > 0 ? `${checks.failed} failed` : null, checks.pending > 0 ? `${checks.pending} pending` : null].filter(Boolean).join(", ");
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
