// Why a run sat idle.
//
// Each source of a wait becomes a signal over a stretch of time. An idle gap
// takes the reason of the signal that covers most of it, provided that signal
// covers at least half the gap; otherwise the reason is left unknown rather
// than guessed.
import { threadIdIn } from "./runs";
import type { ThreadActivity, VerificationRow, WaitReason, WaitSignal } from "./model";

export const WAIT_REASON_LABELS: Record<WaitReason, string> = {
  question: "Waiting on Peter: a question",
  gate: "Waiting on Peter: a Trail gate",
  decision: "Waiting on Peter: a decision task",
  "usage-limit": "Usage limit",
  lease: "Waiting on a lease",
  "merge-queue": "Queued for merge",
};

/** The reasons that put a run in "Waiting on Peter". */
export const PETER_REASONS: readonly WaitReason[] = ["question", "gate", "decision"];

/** A Trail step, as the Trail plugin's `trail_view` reports it. */
export type TrailStep = {
  title: string;
  gate: boolean;
  startedAt: number | null;
  endedAt: number | null;
  request: { summary: string } | null;
};

/** A decision task under the run's task. */
export type DecisionTask = { key: string; title: string; createdAt: number; closedAt: number | null };

export type SignalSources = {
  activities: readonly ThreadActivity[];
  trailSteps: readonly TrailStep[];
  decisions: readonly DecisionTask[];
  verification: readonly VerificationRow[];
  /** When a pull request of the run sits in GitHub's merge queue now. */
  inMergeQueueSince: number | null;
};

export function waitSignals(sources: SignalSources): WaitSignal[] {
  const signals: WaitSignal[] = [];
  for (const activity of sources.activities) {
    for (const question of activity.questions) {
      signals.push({ start: question.start, end: question.end, reason: "question", detail: question.prompt });
    }
    for (const limit of activity.usageLimits) {
      signals.push({ start: limit.start, end: limit.end, reason: "usage-limit", detail: limit.detail });
    }
  }
  for (const step of sources.trailSteps) {
    if (!step.gate || step.request === null || step.startedAt === null) continue;
    signals.push({ start: step.startedAt, end: step.endedAt, reason: "gate", detail: step.request.summary });
  }
  for (const decision of sources.decisions) {
    signals.push({ start: decision.createdAt, end: decision.closedAt, reason: "decision", detail: `${decision.key} ${decision.title}` });
  }
  for (const row of sources.verification) {
    if (row.leaseWaitMs === null || row.leaseWaitMs <= 0) continue;
    signals.push({ start: row.startedAt, end: row.startedAt + row.leaseWaitMs, reason: "lease", detail: row.requirement });
  }
  if (sources.inMergeQueueSince !== null) {
    signals.push({ start: sources.inMergeQueueSince, end: null, reason: "merge-queue", detail: "In GitHub's merge queue" });
  }
  return signals;
}

function overlap(start: number, end: number, signal: WaitSignal, now: number): number {
  const signalEnd = signal.end ?? now;
  return Math.max(0, Math.min(end, signalEnd) - Math.max(start, signal.start));
}

/** The reason for an idle stretch, or null when nothing covers at least half of it. */
export function reasonFor(start: number, end: number, signals: readonly WaitSignal[], now: number): WaitSignal | null {
  const length = end - start;
  if (length <= 0) return null;
  let best: { signal: WaitSignal; covered: number } | null = null;
  for (const signal of signals) {
    const covered = overlap(start, end, signal, now);
    if (covered <= 0) continue;
    // Ties go to Peter's reasons first, in the order of WAIT_REASON_LABELS.
    const better =
      best === null ||
      covered > best.covered ||
      (covered === best.covered && reasonRank(signal.reason) < reasonRank(best.signal.reason));
    if (better) best = { signal, covered };
  }
  return best !== null && best.covered * 2 >= length ? best.signal : null;
}

const REASON_ORDER = Object.keys(WAIT_REASON_LABELS) as WaitReason[];
function reasonRank(reason: WaitReason): number {
  return REASON_ORDER.indexOf(reason);
}

/** Signals still open now. */
export function openSignals(signals: readonly WaitSignal[], now: number): WaitSignal[] {
  return signals.filter((signal) => signal.start <= now && (signal.end === null || signal.end > now));
}

/** Verification rows for one run: those whose worktree names one of its threads. */
export function rowsForThreads<T extends Pick<VerificationRow, "worktree">>(rows: readonly T[], threadIds: ReadonlySet<string>): T[] {
  return rows.filter((row) => {
    const id = threadIdIn(row.worktree);
    return id !== null && threadIds.has(id);
  });
}
