// Runs: one row per run, newest first. Who started it, when, where it runs,
// where it stands, and its pull request. A standing coordinator, such as the
// merge queue thread, is not a run: it has its own tab, where its row leads
// with what needs Peter and heads its work items. Its work items are runs and
// stay in the Runs list, each with its own status and pull request; the counts
// and filters see them, never the coordinator. Failed and Blocked read oldest
// first, each with how long it has sat and why. Both tabs filter by who
// started the work and the machine it runs on; this BB sees only its own runs.
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Icon } from "./icon";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { RUN_STATUS_LABELS, type RunStatus } from "../model";
import type { RunSummary } from "../contract";
import { ago, dateTime, plural } from "./format";
import { ANY_SCOPE, coordinatorLine, coordinatorsIn, listOrder, machineOf, personOf, scopeOptions, scopeRuns, seatLine, statusCounts, statusLine, type RunScope } from "./glance";
import { useHost, useLoad, useNow } from "./host";
import { Chip, EmptyState, PrChip, Spinner, StarterTile, StatusGlyph, Tabs, UnavailableNote } from "./parts";

/** Peter's attention first, then the rest in the order a run moves through them. */
const STATUS_ORDER: RunStatus[] = ["waiting", "running", "blocked", "failed", "complete"];

// The list holds every run, a few hundred rows of which a screen shows a
// dozen: rows out of view skip layout and paint until they near it. Each
// keeps its last laid-out height once seen; the sizes here are first guesses.
const OFFSCREEN_ROW = "[content-visibility:auto] [contain-intrinsic-size:auto_60px]";
const OFFSCREEN_GROUP = "[content-visibility:auto] [contain-intrinsic-size:auto_390px]";

/** Each BB is its own server, so a filter never claims a collaborator has no runs. */
const ONLY_THIS_BB = "This BB sees only its own runs. A collaborator's runs reach you through GitHub, as their pull requests.";

/**
 * The list's view, kept while the panel stays open: back from a run lands on
 * the tab, filters and search Peter left. Memory only; a reload starts fresh.
 */
const kept = {
  section: "runs" as "runs" | "coordinators",
  scope: ANY_SCOPE as RunScope,
  status: null as RunStatus | null,
  query: "",
  expanded: new Set<string>() as ReadonlySet<string>,
};
function useKept<K extends keyof typeof kept>(key: K) {
  const state = useState<(typeof kept)[K]>(kept[key]);
  useEffect(() => {
    kept[key] = state[0];
  }, [key, state[0]]);
  return state;
}

export function RunsPage() {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad("runs_list", () => host.runsList());
  const [section, setSection] = useKept("section");
  const [scope, setScope] = useKept("scope");
  const [status, setStatus] = useKept("status");
  const [query, setQuery] = useKept("query");

  const coordinators = useMemo(() => coordinatorsIn(data?.runs ?? []), [data]);
  const everyRun = useMemo(() => scopeRuns(data?.runs ?? [], ANY_SCOPE), [data]);
  const scoped = useMemo(() => scopeRuns(data?.runs ?? [], scope), [data, scope]);
  // Each menu counts the runs the other filter leaves.
  const people = useMemo(
    () => scopeOptions(scopeRuns(data?.runs ?? [], { ...scope, person: null }), (run) => personOf(run, coordinators), scope.person),
    [data, scope, coordinators],
  );
  const machines = useMemo(() => scopeOptions(scopeRuns(data?.runs ?? [], { ...scope, machine: null }), machineOf, scope.machine), [data, scope]);
  /** Each coordinator with every work item the list holds, newest coordinator first. */
  const groups = useMemo(() => {
    const items = new Map<string, RunSummary[]>();
    for (const run of data?.runs ?? []) {
      if (run.partOf === null) continue;
      const list = items.get(run.partOf.rootId) ?? [];
      list.push(run);
      items.set(run.partOf.rootId, list);
    }
    const needle = query.trim().toLowerCase();
    return [...coordinators.values()]
      .filter((coordinator) => (scope.person === null || coordinator.starter.label === scope.person) && (scope.machine === null || machineOf(coordinator) === scope.machine))
      .filter((coordinator) => needle === "" || coordinator.title.toLowerCase().includes(needle))
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((coordinator) => ({ coordinator, items: (items.get(coordinator.rootId) ?? []).sort((left, right) => right.startedAt - left.startedAt) }));
  }, [data, coordinators, scope, query]);
  const counts = useMemo(() => statusCounts(scoped), [scoped]);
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
      .sort(listOrder(status));
  }, [scoped, status, query]);
  const [expanded, setExpanded] = useKept("expanded");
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
  const needsYou = groups.some((group) => group.items.some((item) => item.status === "waiting"));
  return (
    <div className="space-y-3">
      <Tabs
        value={section}
        tabs={[
          { value: "runs", label: "Runs", count: scoped.length },
          { value: "coordinators", label: needsYou ? "Coordinators · needs you" : "Coordinators", count: coordinators.size },
        ]}
        onChange={setSection}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ScopeMenu label="Started by" anyLabel="Anyone" value={scope.person} options={people} note={ONLY_THIS_BB} onChange={(person) => setScope((current) => ({ ...current, person }))} />
        <ScopeMenu label="Machine" anyLabel="Any machine" value={scope.machine} options={machines} onChange={(machine) => setScope((current) => ({ ...current, machine }))} />
        {section === "runs" ? (
          <>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            {STATUS_ORDER.filter((entry) => (counts.get(entry) ?? 0) > 0 || entry === status).map((entry) => (
              <FilterChip key={entry} active={status === entry} attention={entry === "waiting"} onClick={() => setStatus((current) => (current === entry ? null : entry))}>
                {entry === "waiting" ? <StatusGlyph status="waiting" className="size-3.5" /> : null}
                {RUN_STATUS_LABELS[entry]}
                <span className="font-mono text-xs opacity-70">{counts.get(entry) ?? 0}</span>
              </FilterChip>
            ))}
          </>
        ) : null}
        {(section === "runs" && status !== null) || scope.person !== null || scope.machine !== null ? (
          <button
            type="button"
            className="cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={() => {
              setStatus(null);
              setScope(ANY_SCOPE);
            }}
          >
            Clear
          </button>
        ) : null}
        <div className="relative ml-auto w-full sm:w-60">
          <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={section === "runs" ? "Search runs or task keys" : "Search coordinators"}
            aria-label={section === "runs" ? "Search runs" : "Search coordinators"}
            className="h-8 pl-8 text-sm"
          />
        </div>
      </div>

      {section === "coordinators" ? (
        groups.length === 0 ? (
          <EmptyState icon="Layers" title={coordinators.size === 0 ? "No standing coordinators" : "No coordinators match"}>
            {coordinators.size === 0 ? "A thread that keeps starting work as its children over days is listed here, apart from runs." : `Change the filters or the search. ${ONLY_THIS_BB}`}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {groups.map((group) => (
              <WorkGroup
                key={group.coordinator.rootId}
                coordinator={group.coordinator}
                items={group.items}
                now={now}
                expanded={expanded.has(group.coordinator.rootId)}
                onToggle={toggle}
                onOpen={open}
              />
            ))}
          </ul>
        )
      ) : shown.length === 0 ? (
        <EmptyState icon="ListFilter" title={everyRun.length === 0 ? "No runs yet" : "No runs match"}>
          {everyRun.length === 0 ? "Runs appear here as BB threads start." : `Change the filters or the search. ${ONLY_THIS_BB}`}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {shown.map((run) => (
            <RunRow key={run.rootId} run={run} now={now} onOpen={open} />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {section === "runs" ? plural(shown.length, "run") : plural(groups.length, "coordinator")} · {plural(data.sources.threads, "thread")} indexed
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

/** A filter with a list of values: who started the work, or the machine it runs on. Shows its value while one is chosen. */
function ScopeMenu({
  label,
  anyLabel,
  value,
  options,
  note,
  onChange,
}: {
  label: string;
  anyLabel: string;
  value: string | null;
  options: { value: string; count: number }[];
  note?: string;
  onChange: (value: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const choose = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "inline-flex h-8 max-w-56 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          value === null ? "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground" : "border-foreground bg-foreground text-background",
        )}
        aria-label={value === null ? `${label}: ${anyLabel}` : `${label}: ${value}`}
      >
        <span className="truncate">{value ?? label}</span>
        <Icon name="ChevronDown" className="size-3.5 shrink-0 opacity-70" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1" aria-label={label}>
        <div role="listbox" aria-label={label} className="max-h-80 overflow-y-auto">
          {[{ value: null, count: null }, ...options].map((option) => (
            <button
              key={option.value ?? ""}
              type="button"
              role="option"
              aria-selected={option.value === value}
              onClick={() => choose(option.value)}
              className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
            >
              <Icon name="Check" className={cn("size-4 shrink-0", option.value === value ? "opacity-100" : "opacity-0")} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{option.value ?? anyLabel}</span>
              {option.count === null ? null : <span className="font-mono text-xs text-muted-foreground">{option.count}</span>}
            </button>
          ))}
        </div>
        {note === undefined ? null : <p className="border-t border-border px-2 pb-1 pt-2 text-xs text-muted-foreground">{note}</p>}
      </PopoverContent>
    </Popover>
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
          <span className={cn("block truncate text-xs", items.some((item) => item.status === "waiting") ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
            {coordinatorLine(items, coordinator.workItems ?? items.length)}
          </span>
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
  // In a coordinator's group the coordinator is the heading; in the Runs list a work item names it.
  const second = [statusLine(run, now), seatLine(run), nested || run.partOf === null ? null : `via ${run.partOf.title}`].filter(Boolean).join(" · ");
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
