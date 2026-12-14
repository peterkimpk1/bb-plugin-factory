// Runs: every run on this BB and every contributor's work, as one list
// (NM-3873). Each row is its status, its title, where it came from and when it
// last moved, newest activity first. A standing coordinator, such as the merge
// queue thread, is listed only while it is live; its work items are rows of
// their own. A contributor's pull request, issue or Discord request that no run
// here made is a row with its GitHub or Discord source.
//
// One row of filters: Mine or All, Needs you, the four statuses, Stalled when
// something has, a date range and the search. Needs you and Stalled are the
// check-ins (src/checkins.ts) that replaced Chief's daily sweeps; each lives in
// the path, so `runs/needs-you` can be bookmarked. The range filters the list
// by activity; the check-ins are about now.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Icon } from "./icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { selectCheckIns, type CheckIn } from "../checkins";
import { discordReadable } from "../contributors";
import { RUN_STATUS_LABELS, type RunStatus } from "../model";
import { NO_CHECK_INS, type RunSummary } from "../contract";
import { DEFAULT_RANGE_KEY, parseRangeKey, rangeBounds } from "../range";
import { chipClass } from "./checkin-bar";
import { LastDayView, NeedsYouView, StalledView } from "./checkin-views";
import { buildFeed, feedCounts, filterFeed, type FeedRow } from "./feed";
import { ago, plural } from "./format";
import { rememberRunsView, useHost, useLoad, useNow } from "./host";
import { EmptyState, Spinner, StatusGlyph, UnavailableNote } from "./parts";
import { RangePicker, useSharedRange } from "./range-picker";
import { FeedRowView } from "./run-row";

const STATUS_CHIPS: RunStatus[] = ["running", "complete", "failed", "blocked"];

/** Each BB is its own server; a collaborator's work reaches you through GitHub and Discord. */
const ONLY_THIS_BB = "This BB sees only its own runs. A collaborator's work shows here from GitHub and Discord.";

/**
 * The list's filters, kept while the panel stays open: back from a run lands on
 * the filters and search you left. Memory only; a reload starts fresh.
 */
const kept = {
  who: "all" as "mine" | "all",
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
  const people = useLoad("contributors_list", () => host.contributorsList()).data ?? null;
  useEffect(() => rememberRunsView(view), [view]);
  const [who, setWho] = useKept("who");
  const [status, setStatus] = useKept("status");
  const [query, setQuery] = useKept("query");
  const [range, pickRange] = useSharedRange();
  const bounds = useMemo(() => rangeBounds(parseRangeKey(range) ?? parseRangeKey(DEFAULT_RANGE_KEY)!, now), [range, now]);

  const feed = useMemo(() => buildFeed(data?.runs ?? [], people), [data, people]);
  // The chips count what Mine or All, the search and the range leave.
  const inRange = useMemo(() => filterFeed(feed, { who, status: null, query, range: bounds }), [feed, who, query, bounds]);
  const counts = useMemo(() => feedCounts(inRange), [inRange]);
  const shown = useMemo(() => (status === null ? inRange : inRange.filter((row) => row.status === status)), [inRange, status]);
  const everyRun = useMemo(() => (data?.runs ?? []).filter((run) => run.workItems === null), [data]);
  const checkIns = data?.checkIns ?? NO_CHECK_INS;
  // The check-ins go through the same Mine or All and search as the list; they are about now, so not the range.
  const picks = useMemo(() => {
    const mine = new Set(feed.filter((row) => row.kind === "run" && row.mine).map((row) => (row.kind === "run" ? row.run.rootId : "")));
    const filter = { query, inScope: (run: RunSummary) => who === "all" || mine.has(run.rootId), scoped: who === "mine" };
    return selectCheckIns(everyRun, checkIns, now, filter);
  }, [feed, everyRun, who, query, checkIns, now]);
  const reviews = useMemo(() => filterFeed(feed, { who, status: "waiting", query, range: null }).filter((row) => row.kind === "pr"), [feed, who, query]);
  const titles = useMemo(() => new Map((data?.runs ?? []).map((run) => [run.rootId, run.title])), [data]);
  const titleOf = useCallback((rootId: string) => titles.get(rootId) ?? null, [titles]);
  // Stable, so each memoized row renders again only when its row changes.
  const openRun = useCallback((rootId: string) => host.go({ page: "run", rootId, threadId: null }), [host]);
  const openRow = useCallback(
    (row: FeedRow) => {
      if (row.kind === "run") host.go({ page: "run", rootId: row.run.rootId, threadId: null });
      else if (row.kind === "coordinator") host.go({ page: "run", rootId: row.coordinator.rootId, threadId: null });
      else if (row.kind === "pr") host.go({ page: "contributor-pr", personId: row.person.id, repo: row.pr.repo, number: row.pr.number });
      else if (row.kind === "issue") host.openUrl(row.issue.url);
      else if (row.request.url !== null) host.openUrl(row.request.url);
      else host.go({ page: "contributors", personId: row.person.id });
    },
    [host],
  );

  if (data === undefined) {
    return loading ? <Spinner label="Reading runs" /> : <EmptyState icon="CloudOff" title="Runs could not be read">{error}</EmptyState>;
  }
  // Right after a reload the service is still loading the index from the store.
  if (data.runs.length === 0 && data.sources.threads === 0 && data.sources.indexedAt === null) return <Spinner label="Reading runs" />;
  const needsYou = picks.counts["needs-you"] + reviews.length;
  const goAll = (next: RunStatus | null) => {
    setStatus(next);
    if (view !== "all") host.go({ page: "runs", view: "all" });
  };
  const goView = (next: CheckIn) => {
    setStatus(null);
    host.go({ page: "runs", view: view === next ? "all" : next });
  };
  const unavailable = [
    ...data.sources.unavailable,
    ...(people === null || people.github.state === "ok" || people.github.state === "off" ? [] : ["GitHub"]),
    ...(people === null || discordReadable(people.discord) || people.discord.state === "off" ? [] : ["Discord"]),
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Whose work" className="inline-flex h-8 items-center rounded-full border border-border p-0.5">
          {(["mine", "all"] as const).map((entry) => (
            <button
              key={entry}
              type="button"
              aria-pressed={who === entry}
              onClick={() => setWho(entry)}
              className={cn(
                "h-full cursor-pointer rounded-full px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                who === entry ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {entry === "mine" ? "Mine" : "All"}
            </button>
          ))}
        </div>
        <FilterChip active={view === "needs-you"} attention={needsYou > 0} onClick={() => goView("needs-you")} title="Runs waiting on you, open decisions and pull requests ready for your review">
          <StatusGlyph status="waiting" className="size-3.5" />
          Needs you
          <span className="font-mono text-xs tabular-nums opacity-70">{needsYou}</span>
        </FilterChip>
        {STATUS_CHIPS.map((entry) => (
          <FilterChip key={entry} active={view === "all" && status === entry} onClick={() => goAll(view === "all" && status === entry ? null : entry)}>
            {RUN_STATUS_LABELS[entry]}
            <span className="font-mono text-xs tabular-nums opacity-70">{counts.get(entry) ?? 0}</span>
          </FilterChip>
        ))}
        {picks.counts.stalled > 0 || view === "stalled" ? (
          <FilterChip active={view === "stalled"} onClick={() => goView("stalled")} title="Work with no live thread or wake gate for 24 hours">
            Stalled
            <span className="font-mono text-xs tabular-nums opacity-70">{picks.counts.stalled}</span>
          </FilterChip>
        ) : null}
        {view === "last-24-hours" ? (
          <FilterChip active onClick={() => goView("last-24-hours")} title="Runs that started, failed or ended, and task status changes">
            Last 24 hours
            <span className="font-mono text-xs tabular-nums opacity-70">{picks.counts["last-24-hours"]}</span>
          </FilterChip>
        ) : null}
        <div className="ml-auto flex w-full items-center gap-2 sm:w-auto">
          {view === "all" ? <RangePicker value={range} onChange={pickRange} /> : null}
          <div className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
            <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label="Search runs" className="h-8 pl-8 text-base sm:text-sm" />
          </div>
        </div>
      </div>

      {view !== "all" ? (
        <CheckInList
          view={view}
          picks={picks}
          checkIns={checkIns}
          now={now}
          searching={query.trim() !== ""}
          titleOf={titleOf}
          onOpen={openRun}
          reviews={{ count: reviews.length, rows: reviews.map((row) => <FeedRowView key={row.key} row={row} now={now} onOpen={openRow} />) }}
        />
      ) : shown.length === 0 ? (
        <EmptyState icon="ListFilter" title={feed.length === 0 ? "No runs yet" : "Nothing matches"}>
          {feed.length === 0 ? "Runs appear here as BB threads start." : `Change the filters, the date range or the search. ${ONLY_THIS_BB}`}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {shown.map((row) => (
            <FeedRowView key={row.key} row={row} now={now} onOpen={openRow} />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {view === "all" ? plural(shown.length, "row") : plural(view === "needs-you" ? needsYou : picks.counts[view], "item")} · {plural(data.sources.threads, "thread")} indexed
          {data.sources.indexedAt === null ? "" : `, updated ${ago(data.sources.indexedAt, now)}`}
        </span>
        {data.sources.pendingThreads > 0 ? <span>Reading {plural(data.sources.pendingThreads, "thread")}…</span> : null}
        {view === "all" && range === "1d" ? (
          <button type="button" className="cursor-pointer underline-offset-4 hover:text-foreground hover:underline" onClick={() => goView("last-24-hours")}>
            What moved in the last 24 hours, with task changes
          </button>
        ) : null}
        <UnavailableNote names={unavailable} />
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
function CheckInList({ view, reviews, ...props }: { view: Exclude<CheckIn, "all"> } & Parameters<typeof NeedsYouView>[0]) {
  return (
    <div className="space-y-3">
      {view === "needs-you" ? <NeedsYouView {...props} reviews={reviews} /> : view === "stalled" ? <StalledView {...props} /> : <LastDayView {...props} />}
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
