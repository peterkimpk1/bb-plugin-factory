// The Runs page's three check-ins. Each replaces one of Chief's daily
// check-in automations with a filter Peter opens when he wants it:
//
// - Needs you (the 21:30 decision sweep): runs waiting on you, and open
//   tasks labelled `decision` or `approval`.
// - Stalled (the 12:30 midday sweep): in-progress tasks with no live thread
//   and no wake gate for 24 hours, and runs working or blocked with no new
//   event for 24 hours.
// - Last 24 hours (the 07:00 morning brief): runs that started, failed or
//   ended, and task status changes, in the last 24 hours.
//
// The service joins what it read from BB Tasks and Automations to the index
// (src/checkin-facts.ts). The selections here are pure and take `now`, so the
// page keeps them true as time passes and the tests pin the 24-hour edge.
// Nothing here writes.
import type { CheckIns, Decision, RunSummary, StatusMove, WatchedTask } from "./contract";
import type { RunOutcome } from "./model";

export const DAY_MS = 24 * 60 * 60_000;

export const CHECK_INS = ["all", "needs-you", "stalled", "last-24-hours"] as const;
export type CheckIn = (typeof CHECK_INS)[number];
export const CHECK_IN_LABELS: Record<CheckIn, string> = {
  all: "All",
  "needs-you": "Needs you",
  stalled: "Stalled",
  "last-24-hours": "Last 24 hours",
};
/** What each filter shows, for its tooltip. */
export const CHECK_IN_HINTS: Record<CheckIn, string> = {
  all: "Every run",
  "needs-you": "Runs waiting on you and open decisions",
  stalled: "Work with no live thread or wake gate for 24 hours",
  "last-24-hours": "Runs that started, failed or ended, and task status changes",
};

export function isCheckIn(value: string): value is CheckIn {
  return (CHECK_INS as readonly string[]).includes(value);
}

/**
 * What narrows every check-in: the search, and Started by and Machine. A run
 * shows when it is in scope and matches the search (its title, task key or
 * coordinator). A task row shows when it matches the search (its key or
 * title) and, while Started by or Machine is set, when the run it links to is
 * in scope; a task linked to no run then shows only with both on "All".
 */
export type CheckInFilter = {
  query: string;
  inScope: (run: RunSummary) => boolean;
  /** Started by or Machine is set. */
  scoped: boolean;
};
export const ANY_FILTER: CheckInFilter = { query: "", inScope: () => true, scoped: false };

const has = (needle: string, ...texts: (string | null)[]) => needle === "" || texts.some((text) => (text ?? "").toLowerCase().includes(needle));

/** The Runs search: a run matches on its title, its task key or its coordinator's title. */
export function runMatches(run: Pick<RunSummary, "title" | "taskKey" | "partOf">, query: string): boolean {
  return has(query.trim().toLowerCase(), run.title, run.taskKey, run.partOf?.title ?? null);
}

/** The two tests every list runs: one for a run, one for a task row through the run it links to. */
function shownBy(runs: readonly RunSummary[], filter: CheckInFilter) {
  const needle = filter.query.trim().toLowerCase();
  const byId = new Map(runs.map((run) => [run.rootId, run]));
  return {
    run: (run: RunSummary) => filter.inScope(run) && runMatches(run, needle),
    task: (key: string, title: string, runRootId: string | null) => {
      if (filter.scoped) {
        const run = runRootId === null ? undefined : byId.get(runRootId);
        if (run === undefined || !filter.inScope(run)) return false;
      }
      return has(needle, key, title);
    },
  };
}

/** Open decisions by due date (none last), then oldest first; runs waiting longest first. */
export function needsYou(runs: readonly RunSummary[], checkIns: CheckIns, filter: CheckInFilter = ANY_FILTER): { decisions: Decision[]; runs: RunSummary[] } {
  const shown = shownBy(runs, filter);
  const due = (decision: Decision) => decision.dueDate ?? "9999-12-31";
  return {
    decisions: checkIns.decisions
      .filter((decision) => shown.task(decision.key, decision.title, decision.runRootId))
      .sort((left, right) => due(left).localeCompare(due(right)) || left.createdAt - right.createdAt),
    runs: runs.filter((run) => run.status === "waiting" && shown.run(run)).sort((left, right) => (left.since ?? Infinity) - (right.since ?? Infinity) || left.startedAt - right.startedAt),
  };
}

/**
 * When an in-progress task last moved: the latest observed update to the task, its comments or its attached threads.
 */
export function taskMovedAt(task: Pick<WatchedTask, "threads" | "updatedAt">): number {
  return Math.max(task.updatedAt, ...task.threads.map((thread) => thread.movedAt));
}

/** No live thread, no gate, and nothing moved for 24 hours or more. */
export function isStalledTask(task: WatchedTask, now: number): boolean {
  return task.gate === null && !task.threads.some((thread) => thread.live) && now - taskMovedAt(task) >= DAY_MS;
}

/** Working (or queued for merge) or blocked, with no new event for 24 hours or more. */
export function isStalledRun(run: Pick<RunSummary, "status" | "lastEventAt">, now: number): boolean {
  return (run.status === "running" || run.status === "blocked") && now - run.lastEventAt >= DAY_MS;
}

/**
 * Stalled tasks, then stalled runs, quiet longest first. The filter applies
 * first; then a run that a shown stalled task already links to is not listed
 * twice.
 */
export function stalled(runs: readonly RunSummary[], checkIns: CheckIns, now: number, filter: CheckInFilter = ANY_FILTER): { tasks: WatchedTask[]; runs: RunSummary[] } {
  const shown = shownBy(runs, filter);
  const tasks = checkIns.inProgress
    .filter((task) => isStalledTask(task, now) && shown.task(task.key, task.title, task.runRootId))
    .sort((left, right) => taskMovedAt(left) - taskMovedAt(right));
  const linked = new Set(tasks.map((task) => task.runRootId).filter((id): id is string => id !== null));
  return {
    tasks,
    runs: runs.filter((run) => isStalledRun(run, now) && shown.run(run) && !linked.has(run.rootId)).sort((left, right) => left.lastEventAt - right.lastEventAt),
  };
}

/**
 * One thing a run did. `exact` is false for a merge or close: BB reports no
 * time for those, so `at` is when GitHub last updated the pull request, which
 * a merge or close is never later than.
 */
export type RunMove = { kind: "started" | "failed" | Exclude<RunOutcome, "failed">; at: number; exact: boolean };
export type MovedRun = { run: RunSummary; moves: RunMove[]; at: number };

const within = (at: number, now: number) => at <= now && now - at < DAY_MS;

/**
 * What a run did in the last 24 hours, from times the index carries apart
 * from its status now: it started; its root failed (even if it has started
 * again since); it ended, merged or was closed. A merge or close counts while
 * its pull request was updated in the last 24 hours, and says its time is not
 * reported. Empty when none of these fell in the last 24 hours.
 */
export function runMoves(run: RunSummary, now: number): RunMove[] {
  const moves: RunMove[] = [];
  if (within(run.startedAt, now)) moves.push({ kind: "started", at: run.startedAt, exact: true });
  if (run.failedAt !== null && within(run.failedAt, now)) moves.push({ kind: "failed", at: run.failedAt, exact: true });
  for (const pr of run.terminalPrs ?? (run.pr === null ? [] : [run.pr])) {
    if ((pr.state === "merged" || pr.state === "closed") && pr.updatedAt != null && within(pr.updatedAt, now)) {
      moves.push({ kind: pr.state, at: pr.updatedAt, exact: false });
    }
  }
  const current = (run.outcome === "ended" || run.outcome === "abandoned") && run.endedAt !== null ? { kind: run.outcome, at: run.endedAt } : null;
  const ending = run.observedEnding && run.observedEnding.at > (current?.at ?? 0) ? run.observedEnding : current;
  if (ending && within(ending.at, now)) moves.push({ ...ending, exact: true });
  return moves;
}

/** Runs that moved and task status changes in the last 24 hours, newest first. 24 hours ago exactly is out. */
export function lastDay(runs: readonly RunSummary[], checkIns: CheckIns, now: number, filter: CheckInFilter = ANY_FILTER): { runs: MovedRun[]; tasks: StatusMove[] } {
  const shown = shownBy(runs, filter);
  const moved: MovedRun[] = [];
  for (const run of runs) {
    if (!shown.run(run)) continue;
    const moves = runMoves(run, now);
    if (moves.length > 0) moved.push({ run, moves, at: Math.max(...moves.map((move) => move.at)) });
  }
  return {
    runs: moved.sort((left, right) => right.at - left.at),
    tasks: checkIns.statusMoves
      .filter((move) => within(move.at, now) && shown.task(move.key, move.title, move.runRootId))
      .map((move) => move.changeTimes ? { ...move, changes: move.changeTimes.filter((at) => within(at, now)).length } : move)
      .sort((left, right) => right.at - left.at),
  };
}

export type CheckInPicks = {
  "needs-you": ReturnType<typeof needsYou>;
  stalled: ReturnType<typeof stalled>;
  "last-24-hours": ReturnType<typeof lastDay>;
  /** How many rows each filter shows, under the same search, Started by and Machine. */
  counts: Record<CheckIn, number>;
};

/** All three selections over the same runs and filter, with each one's count. All counts the runs in scope that match the search. */
export function selectCheckIns(runs: readonly RunSummary[], checkIns: CheckIns, now: number, filter: CheckInFilter = ANY_FILTER): CheckInPicks {
  const asked = needsYou(runs, checkIns, filter);
  const quiet = stalled(runs, checkIns, now, filter);
  const day = lastDay(runs, checkIns, now, filter);
  const shown = shownBy(runs, filter);
  return {
    "needs-you": asked,
    stalled: quiet,
    "last-24-hours": day,
    counts: {
      all: runs.filter(shown.run).length,
      "needs-you": asked.decisions.length + asked.runs.length,
      stalled: quiet.tasks.length + quiet.runs.length,
      "last-24-hours": day.runs.length + day.tasks.length,
    },
  };
}

/** A due date as a person reads it, against today in local time, and whether it has passed. */
export function dueLabel(dueDate: string | null, now: number): { text: string; overdue: boolean; today: boolean } | null {
  if (dueDate === null) return null;
  const due = new Date(`${dueDate}T12:00:00`);
  if (Number.isNaN(due.getTime())) return { text: `Due ${dueDate}`, overdue: false, today: false };
  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const days = Math.round((due.getTime() - today.getTime()) / DAY_MS);
  const day = DUE_DAY.format(due);
  if (days === 0) return { text: "Due today", overdue: false, today: true };
  if (days === 1) return { text: "Due tomorrow", overdue: false, today: false };
  if (days < 0) return { text: `Overdue since ${day}`, overdue: true, today: false };
  return { text: `Due ${day}`, overdue: false, today: false };
}
const DUE_DAY = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });
