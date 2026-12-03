// A run's state in the order Peter reads it: whether it needs him, what is
// working now, then what failed or is blocked and for how long, then counts.
import type { RunSummary } from "../contract";
import type { RunStatus } from "../model";
import { ago, duration, plural } from "./format";

/**
 * A coordinator's line from its work items: what needs Peter first, then what
 * is working (or that nothing is), then what failed and what is blocked, then
 * how many items it has started. "2 need you · 1 working · 8 failed · 81 work items".
 */
export function coordinatorLine(items: readonly Pick<RunSummary, "status">[], total: number): string {
  const count = (status: RunStatus) => items.filter((item) => item.status === status).length;
  const waiting = count("waiting");
  const running = count("running");
  return [
    waiting === 0 ? null : `${waiting} ${waiting === 1 ? "needs" : "need"} you`,
    running === 0 ? "Nothing working" : `${running} working`,
    count("failed") === 0 ? null : `${count("failed")} failed`,
    count("blocked") === 0 ? null : `${count("blocked")} blocked`,
    plural(total, "work item"),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/**
 * Why a run stands where it does, with how long when that matters: a blocked
 * run since its `Blocked:` comment, a failed one since the failure, a question
 * since it was asked. Null for a complete run with nothing to say.
 */
export function statusLine(run: Pick<RunSummary, "status" | "statusReason" | "since">, now: number): string | null {
  const reason = run.statusReason;
  if (run.since === null) return reason;
  const age = duration(Math.max(0, now - run.since));
  if (run.status === "blocked") return reason === null ? `Blocked for ${age}` : `Blocked for ${age} · ${reason}`;
  if (run.status === "failed") return reason === null ? `Failed ${ago(run.since, now)}` : `Failed ${ago(run.since, now)} · ${reason}`;
  if (run.status === "waiting") return reason === null ? `Waiting for ${age}` : `${reason} · for ${age}`;
  return reason;
}

/** The runs the Runs list counts and filters: never a coordinator, and with Mine only Peter's (a work item is his when its coordinator is). */
export function scopeRuns(runs: readonly RunSummary[], mine: boolean): RunSummary[] {
  const coordinators = new Map(runs.filter((run) => run.workItems !== null).map((run) => [run.rootId, run]));
  return runs.filter(
    (run) => run.workItems === null && (!mine || run.starter.kind === "peter" || coordinators.get(run.partOf?.rootId ?? "")?.starter.kind === "peter"),
  );
}

/** How many runs stand in each status. */
export function statusCounts(runs: readonly Pick<RunSummary, "status">[]): Map<RunStatus, number> {
  const counts = new Map<RunStatus, number>();
  for (const run of runs) counts.set(run.status, (counts.get(run.status) ?? 0) + 1);
  return counts;
}

/** Failed and Blocked read oldest first, so the pile shows what has sat longest; everything else newest first. */
export function listOrder(status: RunStatus | null): (left: RunSummary, right: RunSummary) => number {
  if (status === "failed" || status === "blocked") return (left, right) => (left.since ?? left.startedAt) - (right.since ?? right.startedAt);
  return (left, right) => right.startedAt - left.startedAt;
}
