// A run's state in the order you read it: whether it needs you, what is
// working now, then what failed or is blocked and for how long, then counts.
import type { RunSummary } from "../contract";
import type { RunStatus } from "../model";
import { ago, duration, modelName, plural } from "./format";

/**
 * A coordinator's line from its work items: what needs you first, then what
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
  if (run.status === "complete") return reason === null ? `Idle for ${age}` : `${reason} · idle ${age}`;
  return reason;
}

/** How many agents and what they ran on: "3 agents · Opus 5.5 xhigh", "4 agents · Opus 5.5 xhigh ×3, Sonnet 5.5 high". */
export function seatLine(run: Pick<RunSummary, "threadCount" | "seats">): string {
  const agents = plural(run.threadCount, "agent");
  const known = run.seats.filter((seat) => seat.model !== null);
  if (known.length === 0) return agents;
  const label = (seat: RunSummary["seats"][number]) => [modelName(seat.model), seat.reasoning].filter(Boolean).join(" ");
  if (run.seats.length === 1) return `${agents} · ${label(known[0]!)}`;
  const shown = known.slice(0, 2).map((seat) => (seat.agents === 1 ? label(seat) : `${label(seat)} ×${seat.agents}`));
  return `${agents} · ${shown.join(", ")}${known.length > 2 ? ", …" : ""}`;
}

/** Narrow the list to runs from one person, on one machine, or both; null is anyone, anywhere. */
export type RunScope = { person: string | null; machine: string | null };
export const ANY_SCOPE: RunScope = { person: null, machine: null };

/**
 * Who a run is from: whoever started it, and for a work item whoever started
 * its coordinator, since the coordinator thread started the item. A run
 * started from Discord is the person whose message started it.
 */
export function personOf(run: Pick<RunSummary, "partOf" | "starter" | "requestedBy">, coordinators: ReadonlyMap<string, Pick<RunSummary, "starter" | "requestedBy">>): string {
  const from = coordinators.get(run.partOf?.rootId ?? "") ?? run;
  if (from.requestedBy) return from.requestedBy.name ?? "A Discord user";
  return from.starter.label;
}

/** Who started a run, as a run's line names them: "you", "Avery Lane from Discord", "Docs desk". */
export function starterName(run: Pick<RunSummary, "starter" | "requestedBy">): string {
  if (run.requestedBy) return run.requestedBy.name === null ? "a Discord user" : `${run.requestedBy.name} from Discord`;
  return run.starter.kind === "you" ? "you" : run.starter.label;
}

const OUTCOME_WORD: Record<string, string> = { merged: "Merged", closed: "Closed", abandoned: "Abandoned" };

/**
 * A run row's one line (NM-3477): its state, how long, and who started it.
 * The reason a run stands where it does is in the row's tooltip and the run
 * page's Why, never here.
 */
export function slimLine(
  run: Pick<RunSummary, "status" | "since" | "startedAt" | "starter" | "requestedBy" | "outcome"> & Partial<Pick<RunSummary, "endedAt" | "lastEventAt">> & { pr?: { updatedAt?: number | null } | null },
  now: number,
): string {
  let state: string;
  if (run.status === "waiting") state = run.since === null ? "Waiting on you" : `Waiting on you for ${duration(Math.max(0, now - run.since))}`;
  else if (run.status === "running") state = `Running, started ${ago(run.startedAt, now)}`;
  else if (run.status === "blocked") state = run.since === null ? "Blocked" : `Blocked for ${duration(Math.max(0, now - run.since))}`;
  else if (run.status === "failed") state = run.since === null ? "Failed" : `Failed ${ago(run.since, now)}`;
  else if (run.outcome === "merged" || run.outcome === "closed") {
    // GitHub's merge or close time; BB reports none, and the run's last event is not it.
    const word = OUTCOME_WORD[run.outcome]!;
    const updated = run.pr?.updatedAt ?? null;
    state = run.endedAt != null ? `${word} ${ago(run.endedAt, now)}` : updated !== null ? `${word} · PR updated ${ago(updated, now)}` : word;
  } else state = `${OUTCOME_WORD[run.outcome ?? ""] ?? "Complete"} ${ago(run.endedAt ?? run.since ?? run.lastEventAt ?? run.startedAt, now)}`;
  return `${state} · by ${starterName(run)}`;
}

export function machineOf(run: Pick<RunSummary, "hostLabel">): string {
  return run.hostLabel ?? "Unknown machine";
}

export function coordinatorsIn(runs: readonly RunSummary[]): Map<string, RunSummary> {
  return new Map(runs.filter((run) => run.workItems !== null).map((run) => [run.rootId, run]));
}

/** The runs the Runs list counts and filters: never a coordinator, and only those in scope. */
export function scopeRuns(runs: readonly RunSummary[], scope: RunScope): RunSummary[] {
  const coordinators = coordinatorsIn(runs);
  return runs.filter(
    (run) => run.workItems === null && (scope.person === null || personOf(run, coordinators) === scope.person) && (scope.machine === null || machineOf(run) === scope.machine),
  );
}

/** Each person or machine the runs name, with how many runs, the most first; the chosen one stays listed at 0. */
export function scopeOptions(runs: readonly RunSummary[], key: (run: RunSummary) => string, chosen: string | null = null): { value: string; count: number }[] {
  const counts = new Map<string, number>(chosen === null ? [] : [[chosen, 0]]);
  for (const run of runs) counts.set(key(run), (counts.get(key(run)) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((left, right) => right.count - left.count || left.value.localeCompare(right.value));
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
