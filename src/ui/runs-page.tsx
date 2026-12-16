// Runs: every run on this BB and every contributor's work, as one list
// (NM-3873). Each row is its status, its title, where it came from and when it
// last moved, newest activity first. A standing coordinator, such as the merge
// queue thread, is listed only while it is live; its work items are rows of
// their own. A contributor's pull request, issue or Discord request that no run
// here made is a row with its GitHub or Discord source.
//
// One row of filters: Mine, Others or All, one Show menu, a date range and the search.
// Show picks all runs, a status, or a check-in: Needs you, Stalled or Last 24
// hours (src/checkins.ts), which replaced Chief's daily sweeps. A check-in lives
// in the path, so `runs/needs-you` can be bookmarked. The range filters the list
// by activity; the check-ins are about now.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "./icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { selectCheckIns, type CheckIn } from "../checkins";
import { discordReadable } from "../contributors";
import { RUN_STATUS_LABELS, type RunStatus } from "../model";
import { NO_CHECK_INS } from "../contract";
import { LastDayView, NeedsYouView, StalledView } from "./checkin-views";
import { buildFeed, feedCounts, filterFeed, inWho, listBounds, type FeedRow, type Who } from "./feed";
import { ago, plural } from "./format";
import { rememberRunsView, useHost, useLoad, useNow } from "./host";
import { EmptyState, Spinner, UnavailableNote } from "./parts";
import { RangePicker, useSharedRange } from "./range-picker";
import { ShowPicker, type ShowOption } from "./show-picker";
import { FeedRowView } from "./run-row";

const WHO_LABEL: Record<Who, string> = { mine: "Mine", others: "Others", all: "All" };
const STATUSES: RunStatus[] = ["running", "complete", "failed", "blocked"];

/** Each BB is its own server; a collaborator's work reaches you through GitHub and Discord. */
const ONLY_THIS_BB = "Runs from this BB only. Collaborators' work comes from GitHub and Discord.";

/**
 * The list's filters, kept while the panel stays open: back from a run lands on
 * the filters and search you left. Memory only; a reload starts fresh.
 */
const kept = {
  who: "all" as Who,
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
  const bounds = useMemo(() => listBounds(range, now), [range, now]);

  const feed = useMemo(() => buildFeed(data?.runs ?? [], people), [data, people]);
  // The Show menu counts what Mine, Others or All, the search and the range leave.
  const inRange = useMemo(() => filterFeed(feed, { who, status: null, query, range: bounds }), [feed, who, query, bounds]);
  const counts = useMemo(() => feedCounts(inRange), [inRange]);
  const shown = useMemo(() => (status === null ? inRange : inRange.filter((row) => row.status === status)), [inRange, status]);
  const everyRun = useMemo(() => (data?.runs ?? []).filter((run) => run.workItems === null), [data]);
  const checkIns = data?.checkIns ?? NO_CHECK_INS;
  // The check-ins go through the same Mine, Others or All and search as the list; they are about now, so not the range.
  const picks = useMemo(() => {
    // A task row naming no run, or a run that is not yours, is Others', so Mine and Others add up to All.
    const mine = new Set(feed.flatMap((row) => (!row.mine ? [] : row.kind === "run" ? [row.run.rootId] : row.kind === "coordinator" ? [row.coordinator.rootId] : [])));
    const filter = { query, inScope: (rootId: string | null) => inWho(who, rootId !== null && mine.has(rootId)) };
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
  const goView = (next: CheckIn) => {
    setStatus(null);
    host.go({ page: "runs", view: view === next ? "all" : next });
  };
  const pickShow = (key: string) => {
    if (key === "needs-you" || key === "stalled" || key === "last-24-hours") {
      setStatus(null);
      host.go({ page: "runs", view: key });
      return;
    }
    setStatus(key === "all" ? null : (key as RunStatus));
    if (view !== "all") host.go({ page: "runs", view: "all" });
  };
  const showOptions: ShowOption[] = [
    { key: "all", label: "All runs", count: inRange.length },
    { key: "needs-you", label: "Needs you", count: needsYou, attention: true, title: "Runs waiting on you, open decisions and pull requests ready for your review" },
    ...STATUSES.map((entry, index): ShowOption => ({ key: entry, label: RUN_STATUS_LABELS[entry], count: counts.get(entry) ?? 0, divided: index === 0 })),
    { key: "stalled", label: "Stalled", count: picks.counts.stalled, divided: true, title: "Work with no live thread or wake gate for 24 hours" },
    { key: "last-24-hours", label: "Last 24 hours", count: picks.counts["last-24-hours"], title: "Runs that started, failed or ended, and task status changes" },
  ];
  const unavailable = [
    ...data.sources.unavailable,
    ...(people === null || people.github.state === "ok" || people.github.state === "off" ? [] : ["GitHub"]),
    ...(people === null || discordReadable(people.discord) || people.discord.state === "off" ? [] : ["Discord"]),
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Whose work" className="inline-flex h-8 shrink-0 items-center rounded-md border border-input p-0.5">
          {(["mine", "others", "all"] as const).map((entry) => (
            <button
              key={entry}
              type="button"
              aria-pressed={who === entry}
              onClick={() => setWho(entry)}
              className={cn(
                "h-full cursor-pointer rounded-sm px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                who === entry ? "bg-state-active text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {WHO_LABEL[entry]}
            </button>
          ))}
        </div>
        <ShowPicker options={showOptions} value={view === "all" ? (status ?? "all") : view} onPick={pickShow} />
        {view === "all" ? <RangePicker value={range} onChange={pickRange} /> : null}
        <div className="relative min-w-24 flex-1">
          <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label="Search runs" className="h-8 pl-8 text-base sm:text-sm" />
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

/** The list a check-in filter shows. */
function CheckInList({ view, reviews, ...props }: { view: Exclude<CheckIn, "all"> } & Parameters<typeof NeedsYouView>[0]) {
  return (
    <div className="space-y-3">
      {view === "needs-you" ? <NeedsYouView {...props} reviews={reviews} /> : view === "stalled" ? <StalledView {...props} /> : <LastDayView {...props} />}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">What this filter covers</summary>
        <p className="mt-1">{view === "needs-you"
          ? "Open decisions and approvals, runs waiting on you, and gates on threads active in the last 3 days."
          : view === "stalled"
            ? "In-progress and blocked tasks with no thread activity. Checks refresh every 10 minutes, so a new stall can take that long to show."
            : "Merges, closes, run endings and task changes Factory saw in the last 24 hours, on threads active in the last 3 days."}</p>
        <p className="mt-1">Very large projects are read in part: up to 5,000 tasks per list.</p>
      </details>
    </div>
  );
}
