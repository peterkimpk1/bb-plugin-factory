// Runs: one row per run, newest first, each its status, its title and one
// line with its state, how long and who started it (NM-3477); the run page
// holds the rest. A standing coordinator, such as the merge queue thread, is
// not a run: it heads the list as a row of its own with what its work items
// need, while its work items stay in the list, each with its own status. The
// counts and filters see the work items, never the coordinator. Failed and
// Blocked read oldest first. The list filters by who started the work and the
// machine it runs on; this BB sees only its own runs.
//
// Over the list, the check-ins (src/checkins.ts) filter the page to what
// Chief's three daily check-ins used to report: Needs you, Stalled and Last 24
// hours. The filter lives in the path, so `runs/needs-you` can be bookmarked.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Icon } from "./icon";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { runMatches, selectCheckIns, type CheckIn } from "../checkins";
import { RUN_STATUS_LABELS, type RunStatus } from "../model";
import { NO_CHECK_INS, type RunSummary } from "../contract";
import { CheckInBar, chipClass } from "./checkin-bar";
import { LastDayView, NeedsYouView, StalledView } from "./checkin-views";
import { ago, plural } from "./format";
import { ANY_SCOPE, coordinatorsIn, listOrder, machineOf, personOf, scopeOptions, scopeRuns, statusCounts } from "./glance";
import { rememberRunsView, useHost, useLoad, useNow } from "./host";
import { EmptyState, Spinner, StatusGlyph, UnavailableNote } from "./parts";
import { CoordinatorRow, RunRow } from "./run-row";

/** Your attention first, then the rest in the order a run moves through them. */
const STATUS_ORDER: RunStatus[] = ["waiting", "running", "blocked", "failed", "complete"];

/** Each BB is its own server, so a filter never claims a collaborator has no runs. */
const ONLY_THIS_BB = "This BB sees only its own runs. A collaborator's work reaches you through GitHub and Discord, on Contributors.";

/**
 * The list's view, kept while the panel stays open: back from a run lands on
 * the filters and search you left. Memory only; a reload starts fresh.
 */
const kept = {
  scope: ANY_SCOPE,
  status: null as RunStatus | null,
  query: "",
};
function useKept<K extends keyof typeof kept>(key: K) {
  const state = useState<(typeof kept)[K]>(kept[key]);
  useEffect(() => {
    kept[key] = state[0];
  }, [key, state[0]]);
  return state;
}

export function RunsPage({ view }: { view: CheckIn }) {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad("runs_list", () => host.runsList());
  useEffect(() => rememberRunsView(view), [view]);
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
  /** Each standing coordinator the filters and search leave, newest first, with its work items' statuses. */
  const heads = useMemo(() => {
    const items = new Map<string, RunSummary[]>();
    for (const run of data?.runs ?? []) {
      if (run.partOf === null) continue;
      const list = items.get(run.partOf.rootId) ?? [];
      list.push(run);
      items.set(run.partOf.rootId, list);
    }
    const needle = query.trim().toLowerCase();
    return [...coordinators.values()]
      .filter((coordinator) => (scope.person === null || personOf(coordinator, new Map()) === scope.person) && (scope.machine === null || machineOf(coordinator) === scope.machine))
      .filter((coordinator) => needle === "" || coordinator.title.toLowerCase().includes(needle))
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((coordinator) => ({ coordinator, items: items.get(coordinator.rootId) ?? [] }));
  }, [data, coordinators, scope, query]);
  const counts = useMemo(() => statusCounts(scoped), [scoped]);
  const checkIns = data?.checkIns ?? NO_CHECK_INS;
  // The check-ins and their chip counts go through the same search, Started by and Machine as the list.
  const picks = useMemo(() => {
    const inScope = new Set(scoped.map((run) => run.rootId));
    const filter = { query, inScope: (run: RunSummary) => inScope.has(run.rootId), scoped: scope.person !== null || scope.machine !== null };
    return selectCheckIns(everyRun, checkIns, now, filter);
  }, [everyRun, scoped, scope, query, checkIns, now]);
  const titles = useMemo(() => new Map((data?.runs ?? []).map((run) => [run.rootId, run.title])), [data]);
  const titleOf = useCallback((rootId: string) => titles.get(rootId) ?? null, [titles]);
  const shown = useMemo(
    () => scoped.filter((run) => (status === null || run.status === status) && runMatches(run, query)).sort(listOrder(status)),
    [scoped, status, query],
  );
  // Stable, so each memoized row renders again only when its run changes.
  const open = useCallback((rootId: string) => host.go({ page: "run", rootId, threadId: null }), [host]);

  if (data === undefined) {
    return loading ? <Spinner label="Reading runs" /> : <EmptyState icon="CloudOff" title="Runs could not be read">{error}</EmptyState>;
  }
  // Right after a reload the service is still loading the index from the store.
  if (data.runs.length === 0 && data.sources.threads === 0 && data.sources.indexedAt === null) return <Spinner label="Reading runs" />;
  // Coordinators head the full list only: a status filter or a check-in is about runs.
  const shownHeads = view === "all" && status === null ? heads : [];
  return (
    <div className="space-y-3">
      <CheckInBar value={view} counts={picks.counts} onChange={(next) => host.go({ page: "runs", view: next })} />
      <div className="flex flex-wrap items-center gap-2">
        <ScopeMenu label="Started by" anyLabel="Anyone" value={scope.person} options={people} note={ONLY_THIS_BB} onChange={(person) => setScope((current) => ({ ...current, person }))} />
        <ScopeMenu label="Machine" anyLabel="Any machine" value={scope.machine} options={machines} onChange={(machine) => setScope((current) => ({ ...current, machine }))} />
        {view === "all" ? (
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
        {(view === "all" && status !== null) || scope.person !== null || scope.machine !== null ? (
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
            placeholder={view === "all" ? "Search runs or task keys" : "Search runs, tasks or keys"}
            aria-label="Search runs"
            className="h-8 pl-8 text-base sm:text-sm"
          />
        </div>
      </div>

      {view !== "all" ? (
        <CheckInList view={view} picks={picks} checkIns={checkIns} now={now} searching={query.trim() !== ""} titleOf={titleOf} onOpen={open} />
      ) : shown.length === 0 && shownHeads.length === 0 ? (
        <EmptyState icon="ListFilter" title={everyRun.length === 0 ? "No runs yet" : "No runs match"}>
          {everyRun.length === 0 ? "Runs appear here as BB threads start." : `Change the filters or the search. ${ONLY_THIS_BB}`}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {shownHeads.map((head) => (
            <CoordinatorRow key={head.coordinator.rootId} coordinator={head.coordinator} items={head.items} onOpen={open} />
          ))}
          {shown.map((run) => (
            <RunRow key={run.rootId} run={run} now={now} onOpen={open} />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {view === "all" ? plural(shown.length, "run") : plural(picks.counts[view], "item")} · {plural(data.sources.threads, "thread")} indexed
          {data.sources.indexedAt === null ? "" : `, updated ${ago(data.sources.indexedAt, now)}`}
        </span>
        {data.sources.pendingThreads > 0 ? <span>Reading {plural(data.sources.pendingThreads, "thread")}…</span> : null}
        <UnavailableNote names={data.sources.unavailable} />
      </div>
    </div>
  );
}

/** A filter toggle. `attention` tints it amber while it is off: runs waiting on you. */
function FilterChip({ active, attention = false, onClick, children, title }: { active: boolean; attention?: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button type="button" aria-pressed={active} title={title} onClick={onClick} className={chipClass(active, attention)}>
      {children}
    </button>
  );
}

/** The list a check-in filter shows. */
function CheckInList({ view, ...props }: { view: Exclude<CheckIn, "all"> } & Parameters<typeof NeedsYouView>[0]) {
  const View = { "needs-you": NeedsYouView, stalled: StalledView, "last-24-hours": LastDayView }[view];
  return (
    <div className="space-y-3">
      <View {...props} />
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">What this filter covers</summary>
        <p className="mt-1">Factory reads up to 5,000 tasks per project for each list. Archived runs use the configured index window (14 days by default), up to 1,000 archived threads per pass.</p>
        {view === "needs-you" && <p className="mt-1">Trail gates cover threads updated in the last 3 days and recently opened run pages. Undated waits follow waits with a known start.</p>}
        {view === "stalled" && <>
          <p className="mt-1">Each pass reads attached-thread lists for up to 40 tasks and checks up to 20 off-list thread IDs directly. For an idle off-list thread, Factory also checks for a pending interaction and uses its BB update time for activity. Tasks wait for confirmed thread states.</p>
          <p className="mt-1">Factory reads comments for up to 30 tasks per pass, shared with blocked reasons and status changes. For up to 30 quiet candidates it also checks file dates on the task and its comments. Quiet candidates wait for these checks. These reads and thread-state checks refresh after 10 minutes, oldest attempt first.</p>
          <p className="mt-1">Within 30 minutes of a possible stall, tasks with an attached thread that can receive a wake trigger a project automation check, cached for 30 minutes. A missing list can leave a gated task visible.</p>
          <p className="mt-1">After 23 hours without an indexed event, Factory checks the newest event for up to 20 working threads per pass, cached for 10 minutes. A working thread awaiting its first check counts as active.</p>
        </>}
        {view === "last-24-hours" && <>
          <p className="mt-1">Each pass checks up to 200 environments with threads updated in the last 3 days, plus 20 older environments with open or draft PRs seen since Factory started. Older PR checks rotate, at least 10 minutes apart. Factory keeps an observed merge or close for 24 hours from the PR update it first saw in that state, including after a reopen.</p>
          <p className="mt-1">Up to 30 task comment histories per pass are shared with Stalled and blocked reasons. The latest observed run ending and observed task changes stay through their 24-hour windows, including after work resumes. Observation history starts with the service. An abandoned run reaches 7 days without indexed activity while its PR is still open.</p>
        </>}
      </details>
    </div>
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
