// Runs: one row per run, newest first. Who started it, when, where it runs,
// where it stands, and its pull request. A standing coordinator, such as the
// merge queue thread, is a group: its row heads its work items, each with its
// own status and pull request. The counts and filters see the work items, not
// the coordinator, which is always running.
import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { Icon } from "./icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { RUN_STATUS_LABELS, type RunStatus } from "../model";
import type { RunSummary } from "../contract";
import { ago, dateTime, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { Chip, EmptyState, PrChip, Spinner, StarterTile, StatusGlyph, UnavailableNote } from "./parts";

/** Peter's attention first, then the rest in the order a run moves through them. */
const STATUS_ORDER: RunStatus[] = ["waiting", "running", "blocked", "failed", "complete"];

// The list holds every run, a few hundred rows of which a screen shows a
// dozen: rows out of view skip layout and paint until they near it. Each
// keeps its last laid-out height once seen; the sizes here are first guesses.
const OFFSCREEN_ROW = "[content-visibility:auto] [contain-intrinsic-size:auto_60px]";
const OFFSCREEN_GROUP = "[content-visibility:auto] [contain-intrinsic-size:auto_390px]";

export function RunsPage() {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad("runs_list", () => host.runsList());
  const [mine, setMine] = useState(false);
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [query, setQuery] = useState("");

  const coordinators = useMemo(() => new Map((data?.runs ?? []).filter((run) => run.workItems !== null).map((run) => [run.rootId, run])), [data]);
  const scoped = useMemo(
    () =>
      (data?.runs ?? []).filter(
        (run) => run.workItems === null && (!mine || run.starter.kind === "peter" || coordinators.get(run.partOf?.rootId ?? "")?.starter.kind === "peter"),
      ),
    [data, mine, coordinators],
  );
  const counts = useMemo(() => {
    const result = new Map<RunStatus, number>(STATUS_ORDER.map((entry) => [entry, 0]));
    for (const run of scoped) result.set(run.status, (result.get(run.status) ?? 0) + 1);
    return result;
  }, [scoped]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return scoped
      .filter((run) => status === null || run.status === status)
      .filter(
        (run) =>
          needle === "" ||
          run.title.toLowerCase().includes(needle) ||
          (run.taskKey ?? "").toLowerCase().includes(needle) ||
          (run.partOf?.title ?? "").toLowerCase().includes(needle),
      )
      .sort((left, right) => right.startedAt - left.startedAt);
  }, [scoped, status, query]);
  /** Shown runs, with each coordinator's work items gathered under it at the place of its newest one. */
  const rows = useMemo(() => {
    const result: ({ kind: "run"; run: RunSummary } | { kind: "group"; coordinator: RunSummary; items: RunSummary[] })[] = [];
    const groups = new Map<string, RunSummary[]>();
    for (const run of shown) {
      const coordinator = run.partOf === null ? undefined : coordinators.get(run.partOf.rootId);
      if (coordinator === undefined) {
        result.push({ kind: "run", run });
        continue;
      }
      const items = groups.get(coordinator.rootId);
      if (items !== undefined) items.push(run);
      else {
        const created = [run];
        groups.set(coordinator.rootId, created);
        result.push({ kind: "group", coordinator, items: created });
      }
    }
    return result;
  }, [shown, coordinators]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // Stable, so each memoized row renders again only when its run changes.
  const open = useCallback((rootId: string) => host.go({ page: "run", rootId, threadId: null }), [host]);
  const toggle = useCallback(
    (rootId: string) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(rootId)) next.add(rootId);
        return next;
      }),
    [],
  );

  if (data === undefined) {
    return loading ? <Spinner label="Reading runs" /> : <EmptyState icon="CloudOff" title="Runs could not be read">{error}</EmptyState>;
  }
  // Right after a reload the service is still loading the index from the store.
  if (data.runs.length === 0 && data.sources.threads === 0 && data.sources.indexedAt === null) return <Spinner label="Reading runs" />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FilterChip active={mine} onClick={() => setMine((value) => !value)} title="Runs you started yourself, not through a desk or an automation">
          Mine
        </FilterChip>
        <span className="mx-1 h-5 w-px bg-border" aria-hidden />
        {STATUS_ORDER.filter((entry) => (counts.get(entry) ?? 0) > 0 || entry === status).map((entry) => (
          <FilterChip key={entry} active={status === entry} attention={entry === "waiting"} onClick={() => setStatus((current) => (current === entry ? null : entry))}>
            {entry === "waiting" ? <StatusGlyph status="waiting" className="size-3.5" /> : null}
            {RUN_STATUS_LABELS[entry]}
            <span className="font-mono text-xs opacity-70">{counts.get(entry) ?? 0}</span>
          </FilterChip>
        ))}
        {status !== null || mine ? (
          <button
            type="button"
            className="cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={() => {
              setStatus(null);
              setMine(false);
            }}
          >
            Clear
          </button>
        ) : null}
        <div className="relative ml-auto w-full sm:w-60">
          <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search runs or task keys" aria-label="Search runs" className="h-8 pl-8 text-sm" />
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon="ListFilter" title={scoped.length === 0 ? "No runs yet" : "No runs match"}>
          {scoped.length === 0 ? "Runs appear here as BB threads start." : "Change the filters or the search."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {rows.map((row) =>
            row.kind === "run" ? (
              <RunRow key={row.run.rootId} run={row.run} now={now} onOpen={open} />
            ) : (
              <WorkGroup
                key={row.coordinator.rootId}
                coordinator={row.coordinator}
                items={row.items}
                now={now}
                expanded={expanded.has(row.coordinator.rootId)}
                onToggle={toggle}
                onOpen={open}
              />
            ),
          )}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {plural(shown.length, "run")} · {plural(data.sources.threads, "thread")} indexed
          {data.sources.indexedAt === null ? "" : `, updated ${ago(data.sources.indexedAt, now)}`}
        </span>
        {data.sources.pendingThreads > 0 ? <span>Reading {plural(data.sources.pendingThreads, "thread")}…</span> : null}
        <UnavailableNote names={data.sources.unavailable} />
      </div>
    </div>
  );
}

/** A filter toggle. `attention` tints it amber while it is off: runs waiting on Peter. */
function FilterChip({ active, attention = false, onClick, children, title }: { active: boolean; attention?: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active
          ? "border-foreground bg-foreground text-background"
          : attention
            ? "border-amber-500/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-200"
            : "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Work items shown under a coordinator before "Show all". */
const GROUP_PREVIEW = 5;

const WorkGroup = memo(function WorkGroup({
  coordinator,
  items,
  now,
  expanded,
  onToggle,
  onOpen,
}: {
  coordinator: RunSummary;
  items: RunSummary[];
  now: number;
  expanded: boolean;
  onToggle: (rootId: string) => void;
  onOpen: (rootId: string) => void;
}) {
  const where = [coordinator.projectName, coordinator.hostLabel].filter((part): part is string => part !== null).join(" · ");
  const visible = expanded ? items : items.slice(0, GROUP_PREVIEW);
  return (
    <li className={OFFSCREEN_GROUP}>
      <button
        type="button"
        onClick={() => onOpen(coordinator.rootId)}
        className="grid w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 bg-muted/40 px-3 py-2.5 text-left hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
      >
        <Icon name="Layers" className="size-4 text-muted-foreground" aria-label="Standing coordinator" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">{coordinator.title}</span>
          <span className="block truncate text-xs text-muted-foreground">Standing coordinator · {plural(coordinator.workItems ?? items.length, "work item")}</span>
        </span>
        <span className="flex items-center gap-2">
          {where === "" ? null : (
            <Chip icon="Monitor" title={`Runs in ${where}`} className="hidden md:inline-flex">
              {where}
            </Chip>
          )}
          <StarterTile starter={coordinator.starter} />
          <span className="w-20 text-right text-xs text-muted-foreground" title={`Started ${dateTime(coordinator.startedAt)}`}>
            {ago(coordinator.startedAt, now)}
          </span>
        </span>
      </button>
      <ul className="divide-y divide-border border-t border-border">
        {visible.map((run) => (
          <RunRow key={run.rootId} run={run} now={now} nested onOpen={onOpen} />
        ))}
      </ul>
      {items.length > GROUP_PREVIEW ? (
        <button
          type="button"
          onClick={() => onToggle(coordinator.rootId)}
          aria-expanded={expanded}
          className="flex w-full cursor-pointer items-center gap-1.5 border-t border-border py-2 pl-10 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:bg-state-hover focus-visible:outline-none"
        >
          <Icon name={expanded ? "ChevronUp" : "ChevronDown"} className="size-3.5" aria-hidden />
          {expanded ? "Show fewer" : `Show ${items.length - GROUP_PREVIEW} more`}
        </button>
      ) : null}
    </li>
  );
});

const RunRow = memo(function RunRow({ run, now, nested = false, onOpen: openRun }: { run: RunSummary; now: number; nested?: boolean; onOpen: (rootId: string) => void }) {
  const onOpen = () => openRun(run.rootId);
  const where = [run.projectName, run.hostLabel].filter((part): part is string => part !== null).join(" · ");
  const second = [run.status === "complete" && run.statusReason === null ? null : run.statusReason, plural(run.threadCount, "agent")].filter(Boolean).join(" · ");
  // The whole row opens the run: its button stretches over the row. The pull
  // request is a link of its own, never inside the button; the cluster it sits
  // in rises above the button so its tooltips show, and opens the run too.
  return (
    <li
      className={cn(
        "relative grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 py-2.5 pr-3 hover:bg-state-hover has-[button:focus-visible]:bg-state-hover",
        nested ? "pl-10" : cn("pl-3", OFFSCREEN_ROW),
      )}
    >
      <StatusGlyph status={run.status} />
      <button type="button" onClick={onOpen} className="min-w-0 cursor-pointer text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-sm font-medium">{run.title}</span>
          {run.taskKey === null || run.title.includes(run.taskKey) ? null : <span className="shrink-0 font-mono text-xs text-muted-foreground">{run.taskKey}</span>}
        </span>
        <span className={cn("block truncate text-xs", run.status === "waiting" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{second}</span>
      </button>
      <span className="relative z-10 flex cursor-pointer items-center gap-2" onClick={onOpen}>
        {run.pr === null ? null : (
          <span className="hidden sm:inline-flex" onClick={(event) => event.stopPropagation()}>
            <PrChip pr={run.pr} onPlainClick={onOpen} />
          </span>
        )}
        {where === "" || nested ? null : (
          <Chip icon="Monitor" title={`Runs in ${where}`} className="hidden md:inline-flex">
            {where}
          </Chip>
        )}
        {nested ? null : <StarterTile starter={run.starter} />}
        <span className="w-20 text-right text-xs text-muted-foreground" title={`Started ${dateTime(run.startedAt)}`}>
          {ago(run.startedAt, now)}
        </span>
      </span>
    </li>
  );
});
