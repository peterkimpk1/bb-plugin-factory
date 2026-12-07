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

/** Open decisions by due date (none last), then oldest first; runs waiting longest first. */
export function needsYou(runs: readonly RunSummary[], checkIns: CheckIns): { decisions: Decision[]; runs: RunSummary[] } {
  const due = (decision: Decision) => decision.dueDate ?? "9999-12-31";
  return {
    decisions: [...checkIns.decisions].sort((left, right) => due(left).localeCompare(due(right)) || left.createdAt - right.createdAt),
    runs: runs.filter((run) => run.status === "waiting").sort((left, right) => (left.since ?? left.startedAt) - (right.since ?? right.startedAt)),
  };
}

/** When an in-progress task last moved: its newest thread, or the task itself when no thread is attached. */
export function taskMovedAt(task: Pick<WatchedTask, "threads" | "updatedAt">): number {
  return task.threads.length === 0 ? task.updatedAt : Math.max(...task.threads.map((thread) => thread.movedAt));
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
 * Stalled tasks, then stalled runs, quiet longest first. A run a stalled task
 * already links to is not listed twice.
 */
export function stalled(runs: readonly RunSummary[], checkIns: CheckIns, now: number): { tasks: WatchedTask[]; runs: RunSummary[] } {
  const tasks = checkIns.inProgress.filter((task) => isStalledTask(task, now)).sort((left, right) => taskMovedAt(left) - taskMovedAt(right));
  const linked = new Set(tasks.map((task) => task.runRootId).filter((id): id is string => id !== null));
  return {
    tasks,
    runs: runs.filter((run) => isStalledRun(run, now) && !linked.has(run.rootId)).sort((left, right) => left.lastEventAt - right.lastEventAt),
  };
}

export type RunMove = { kind: "started" | "failed" | Exclude<RunOutcome, "failed">; at: number };
export type MovedRun = { run: RunSummary; moves: RunMove[]; at: number };

const within = (at: number, now: number) => at <= now && now - at < DAY_MS;

/**
 * What a run did in the last 24 hours: started, failed (when its failure
 * landed), or ended with an outcome (when its last turn ended). Empty when
 * none of these fell in the last 24 hours.
 */
export function runMoves(run: RunSummary, now: number): RunMove[] {
  const moves: RunMove[] = [];
  if (within(run.startedAt, now)) moves.push({ kind: "started", at: run.startedAt });
  if (run.status === "failed" && run.since !== null && within(run.since, now)) moves.push({ kind: "failed", at: run.since });
  if (run.status === "complete" && run.outcome !== null && run.outcome !== "failed" && within(run.lastActiveAt, now)) moves.push({ kind: run.outcome, at: run.lastActiveAt });
  return moves;
}

/** Runs that moved and task status changes in the last 24 hours, newest first. 24 hours ago exactly is out. */
export function lastDay(runs: readonly RunSummary[], checkIns: CheckIns, now: number): { runs: MovedRun[]; tasks: StatusMove[] } {
  const moved: MovedRun[] = [];
  for (const run of runs) {
    const moves = runMoves(run, now);
    if (moves.length > 0) moved.push({ run, moves, at: Math.max(...moves.map((move) => move.at)) });
  }
  return {
    runs: moved.sort((left, right) => right.at - left.at),
    tasks: checkIns.statusMoves.filter((move) => within(move.at, now)).sort((left, right) => right.at - left.at),
  };
}

export type CheckInPicks = {
  "needs-you": ReturnType<typeof needsYou>;
  stalled: ReturnType<typeof stalled>;
  "last-24-hours": ReturnType<typeof lastDay>;
  /** How many rows each filter shows. */
  counts: Record<CheckIn, number>;
};

/** All three selections over the same runs, with each filter's count. */
export function selectCheckIns(runs: readonly RunSummary[], checkIns: CheckIns, now: number): CheckInPicks {
  const asked = needsYou(runs, checkIns);
  const quiet = stalled(runs, checkIns, now);
  const day = lastDay(runs, checkIns, now);
  return {
    "needs-you": asked,
    stalled: quiet,
    "last-24-hours": day,
    counts: {
      all: runs.length,
      "needs-you": asked.decisions.length + asked.runs.length,
      stalled: quiet.tasks.length + quiet.runs.length,
      "last-24-hours": day.runs.length + day.tasks.length,
    },
  };
}

const has = (needle: string, ...texts: (string | null)[]) => texts.some((text) => (text ?? "").toLowerCase().includes(needle));
const runHas = (needle: string, run: RunSummary) => has(needle, run.title, run.taskKey, run.partOf?.title ?? null);

/** What a search leaves of the picks: a run by its title, task key or coordinator; a task by its key or title. */
export function searchPicks(picks: CheckInPicks, query: string): CheckInPicks {
  const needle = query.trim().toLowerCase();
  if (needle === "") return picks;
  const asked = { decisions: picks["needs-you"].decisions.filter((entry) => has(needle, entry.key, entry.title)), runs: picks["needs-you"].runs.filter((run) => runHas(needle, run)) };
  const quiet = { tasks: picks.stalled.tasks.filter((task) => has(needle, task.key, task.title)), runs: picks.stalled.runs.filter((run) => runHas(needle, run)) };
  const day = { runs: picks["last-24-hours"].runs.filter((moved) => runHas(needle, moved.run)), tasks: picks["last-24-hours"].tasks.filter((move) => has(needle, move.key, move.title)) };
  return {
    "needs-you": asked,
    stalled: quiet,
    "last-24-hours": day,
    counts: {
      all: picks.counts.all,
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
