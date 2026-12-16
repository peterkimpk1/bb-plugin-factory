// Runs and Contributors as one list (NM-3873). Each row is a run, the live
// standing coordinator, or a contributor's pull request, issue or Discord
// request that no run on this BB made. Every row has a status (an issue has
// none), a source and the time it last moved, and the list reads newest
// activity first. A retired or idle coordinator is left out. No JSX here, so
// node:test runs it directly.
import type { Contributor, ContributorThread, ContributorsView, GithubIssue, GithubPr, RunSummary } from "../contract";
import { readyForReview } from "../contributors";
import type { RunStatus } from "../model";
import { DEFAULT_RANGE_KEY, parseRangeKey, rangeBounds } from "../range";

type Base = { key: string; title: string; status: RunStatus | null; source: string; mine: boolean; startedAt: number; at: number; search: string };
export type FeedRow =
  | (Base & { kind: "run"; run: RunSummary })
  | (Base & { kind: "coordinator"; coordinator: RunSummary; items: RunSummary[] })
  | (Base & { kind: "pr"; person: Contributor; pr: GithubPr })
  | (Base & { kind: "issue"; person: Contributor; issue: GithubIssue })
  | (Base & { kind: "request"; person: Contributor; request: ContributorThread });

/** Whose work the list shows. Others is everything Mine leaves out. */
export type Who = "mine" | "others" | "all";
export const inWho = (who: Who, mine: boolean) => who === "all" || (who === "mine") === mine;

export type FeedFilter = {
  who: Who;
  status: RunStatus | null;
  query: string;
  range: { since: number; until: number } | null;
};

/** A contributor's pull request as a run status: ready for your review is waiting on you. */
export function prStatus(pr: Pick<GithubPr, "state" | "review" | "checks">): RunStatus {
  if (pr.state === "merged" || pr.state === "closed") return "complete";
  if (pr.state === "draft") return "running";
  if (pr.checks === "failing") return "failed";
  if (pr.review === "changes_requested") return "blocked";
  return readyForReview(pr) ? "waiting" : "running";
}

const REQUEST_STATUS: Record<ContributorThread["state"], RunStatus> = {
  started: "running",
  asked: "running",
  open: "running",
  replied: "complete",
  refused: "complete",
  failed: "failed",
};

/** Where a run came from: Discord and who asked, its coordinator, a desk or automation, or BB. */
export function runSource(run: RunSummary): string {
  if (run.requestedBy) return `Discord · ${run.requestedBy.name ?? "a Discord user"}`;
  if (run.partOf !== null) return "Coordinator";
  if (run.starter.kind === "desk") return run.starter.label;
  if (run.starter.kind === "automation") return "Automation";
  return "BB";
}

const text = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join("\n").toLowerCase();

/** Every row, newest activity first. A run a contributor's pull request or request belongs to shows once, as its run. */
export function buildFeed(runs: readonly RunSummary[], contributors: ContributorsView | null): FeedRow[] {
  const coordinators = new Map(runs.filter((run) => run.workItems !== null).map((run) => [run.rootId, run]));
  const items = new Map<string, RunSummary[]>();
  for (const run of runs) {
    if (run.partOf === null) continue;
    items.set(run.partOf.rootId, [...(items.get(run.partOf.rootId) ?? []), run]);
  }
  const rows: FeedRow[] = [];
  for (const run of runs) {
    if (run.workItems !== null) {
      if (run.live !== true) continue;
      rows.push({
        kind: "coordinator",
        key: `coordinator:${run.rootId}`,
        coordinator: run,
        items: items.get(run.rootId) ?? [],
        title: run.title,
        status: null,
        source: "Coordinator",
        mine: run.starter.kind === "you",
        startedAt: run.startedAt,
        at: run.lastEventAt,
        search: text(run.title, run.taskKey),
      });
      continue;
    }
    const starter = (run.partOf === null ? undefined : coordinators.get(run.partOf.rootId)) ?? run;
    const source = runSource(run);
    rows.push({
      kind: "run",
      key: `run:${run.rootId}`,
      run,
      title: run.title,
      status: run.status,
      source,
      mine: !run.requestedBy && starter.starter.kind === "you",
      startedAt: run.startedAt,
      at: run.lastEventAt,
      search: text(run.title, run.taskKey, run.partOf?.title, source, run.requestedBy?.githubLogin),
    });
  }
  for (const person of contributors?.people ?? []) {
    const who = text(person.name, person.githubLogin);
    for (const pr of person.prs) {
      if (pr.run !== null) continue;
      rows.push({
        kind: "pr",
        key: `pr:${pr.repo}#${pr.number}`,
        person,
        pr,
        title: pr.title,
        status: prStatus(pr),
        source: `GitHub · ${person.name}`,
        mine: false,
        startedAt: pr.createdAt,
        at: pr.updatedAt,
        search: text(pr.title, `${pr.repo}#${pr.number}`, `#${pr.number}`, who),
      });
    }
    for (const issue of person.issues) {
      rows.push({
        kind: "issue",
        key: `issue:${issue.repo}#${issue.number}`,
        person,
        issue,
        title: issue.title,
        status: null,
        source: `GitHub · ${person.name}`,
        mine: false,
        startedAt: issue.createdAt,
        at: issue.updatedAt,
        search: text(issue.title, `${issue.repo}#${issue.number}`, `#${issue.number}`, who),
      });
    }
    for (const request of person.threads) {
      if (request.run !== null) continue;
      rows.push({
        kind: "request",
        key: `request:${request.threadId}`,
        person,
        request,
        title: request.request,
        status: REQUEST_STATUS[request.state],
        source: `Discord · ${person.name}`,
        mine: false,
        startedAt: request.createdAt,
        at: request.createdAt,
        search: text(request.request, request.taskKey, who),
      });
    }
  }
  return rows.sort((left, right) => right.at - left.at || left.key.localeCompare(right.key));
}

/**
 * The list's bounds for a range key. "Last N days" runs up to now with no end,
 * so a run that starts after the page last read the clock still shows; a range
 * between two dates ends where it says.
 */
export function listBounds(key: string, now: number): { since: number; until: number } {
  const range = parseRangeKey(key) ?? parseRangeKey(DEFAULT_RANGE_KEY)!;
  const bounds = rangeBounds(range, now);
  return range.kind === "last" ? { since: bounds.since, until: Number.POSITIVE_INFINITY } : bounds;
}

/**
 * The rows the filters leave. Mine is what you started and Others the rest; a status keeps only
 * rows in it, so it leaves out the coordinator and issues; the range keeps
 * what was active in it (started before its end, moved after its start).
 */
export function filterFeed(rows: readonly FeedRow[], filter: FeedFilter): FeedRow[] {
  const needle = filter.query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      inWho(filter.who, row.mine) &&
      (filter.status === null || row.status === filter.status) &&
      (needle === "" || row.search.includes(needle)) &&
      (filter.range === null || (row.at >= filter.range.since && row.startedAt < filter.range.until)),
  );
}

/** How many rows stand in each status; rows without one are not counted. */
export function feedCounts(rows: readonly FeedRow[]): Map<RunStatus, number> {
  const counts = new Map<RunStatus, number>();
  for (const row of rows) if (row.status !== null) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  return counts;
}
