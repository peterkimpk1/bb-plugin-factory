// Run rows and run pages, assembled from the index and the outside facts the
// server gathered (desks, Trail, Tasks, pull requests). Pure: the server
// passes everything in, so tests can build any run from fixtures.
import { columnFor } from "./columns";
import { COLUMN_LABELS, type Column, type RunOutcome, type RunStatus, type ThreadActivity, type ThreadFacts, type Turn, type VerificationRow } from "./model";
import { DISCORD_PLUGIN_ID, groupRuns, isWorking, runStatus, starterOf, taskKeyIn, type Desk, type RunMembership } from "./runs";
import { idleGaps, stepAt, turnBlock, verificationBlock, type Block } from "./timeline";
import { receiptSessions } from "./verification";
import type { BlockedNote } from "./blocked";
import { waitSignals, type DecisionTask, type TrailStep } from "./waits";
import type { AgentRow, PrRef, RunDetail, RunSummary } from "./contract";

export type TrailFacts = { needsYou: boolean; gateSummary: string | null; steps: TrailStep[] };
export type OpenDecision = { key: string; title: string; parentKey: string | null };

export type Snapshot = {
  now: number;
  threads: readonly ThreadFacts[];
  activities: ReadonlyMap<string, ThreadActivity>;
  desks: ReadonlyMap<string, Desk>;
  projectNames: ReadonlyMap<string, string>;
  hostNames: ReadonlyMap<string, string>;
  trail: ReadonlyMap<string, TrailFacts>;
  openDecisions: readonly OpenDecision[];
  blockedKeys: ReadonlySet<string>;
  /** Blocked task key → its latest `Blocked:` comment; a blocked key with none is absent. */
  blockedNotes: ReadonlyMap<string, BlockedNote>;
  /** Environment id → its pull request, when the PR status plugin knows one. */
  prs: ReadonlyMap<string, PrRef>;
  observedEndings?: ReadonlyMap<string, NonNullable<RunSummary["observedEnding"]>>;
  recentTerminalPrs?: ReadonlyMap<string, readonly PrRef[]>;
  /** Task key → its label names, lowercased, for the column function. */
  taskLabels: ReadonlyMap<string, readonly string[]>;
  /**
   * Thread → when its newest event of any kind happened, read only for a
   * thread that works with no turn, request or question in about a day. The
   * index keeps no events inside a turn, so without this a long turn looks
   * the same as a hung one.
   */
  latestEvents?: ReadonlyMap<string, number>;
  /** Run root → whose Discord message started it, from the Discord plugin's `starts.authors`. */
  requesters?: ReadonlyMap<string, { name: string; githubLogin: string | null; discordId?: string | null }>;
  /**
   * False when the Discord plugin could not say who asked for its runs: a run
   * it started with no known requester then reads as unknown, not as nobody.
   */
  requestersKnown?: boolean;
  /** Pull request URL → when it merged or closed, from Factory's GitHub read. BB reports neither. */
  prEndings?: ReadonlyMap<string, number>;
};

/** The plugin whose threads are runs started from a Discord message. */
export { DISCORD_PLUGIN_ID } from "./runs";

export type Index = {
  snapshot: Snapshot;
  membership: RunMembership;
  byId: Map<string, ThreadFacts>;
  /** Standing coordinator → its direct children, the work items, oldest first. */
  standing: Map<string, string[]>;
  /** Work item → its coordinator. */
  coordinatorOf: Map<string, string>;
  /** Work item → its threads: the child first, then its descendants by creation time. */
  itemMembers: Map<string, string[]>;
};

/**
 * A run root is a standing coordinator when it keeps starting work as children
 * over days, like the merge queue thread: at least this many children...
 */
const STANDING_MIN_ITEMS = 8;
/** ...created over at least this long. */
const STANDING_MIN_SPREAD_MS = 2 * 24 * 60 * 60_000;

export function buildIndex(snapshot: Snapshot): Index {
  const membership = groupRuns(snapshot.threads, snapshot.desks);
  const byId = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
  // Member lists are in creation order, so each child list is too.
  const childrenOf = new Map<string, string[]>();
  for (const [root, members] of membership.members) {
    for (const id of members) {
      const parentId = byId.get(id)?.parentId;
      if (id === root || parentId === null || parentId === undefined) continue;
      const list = childrenOf.get(parentId) ?? [];
      list.push(id);
      childrenOf.set(parentId, list);
    }
  }
  const standing = new Map<string, string[]>();
  const coordinatorOf = new Map<string, string>();
  const itemMembers = new Map<string, string[]>();
  for (const root of membership.roots) {
    const children = childrenOf.get(root) ?? [];
    if (children.length < STANDING_MIN_ITEMS) continue;
    const first = byId.get(children[0]!)!.createdAt;
    const last = byId.get(children.at(-1)!)!.createdAt;
    if (last - first < STANDING_MIN_SPREAD_MS) continue;
    standing.set(root, children);
    for (const child of children) {
      coordinatorOf.set(child, root);
      const subtree: string[] = [];
      const stack = [child];
      while (stack.length > 0) {
        const id = stack.pop()!;
        subtree.push(id);
        stack.push(...(childrenOf.get(id) ?? []));
      }
      const [head, ...rest] = subtree;
      itemMembers.set(child, [head!, ...rest.sort((left, right) => byId.get(left)!.createdAt - byId.get(right)!.createdAt)]);
    }
  }
  return { snapshot, membership, byId, standing, coordinatorOf, itemMembers };
}

const EMPTY_ACTIVITY: ThreadActivity = { turns: [], latestEventAt: null, firstRequest: null, questions: [], usageLimits: [], model: null, reasoning: null, permission: null, lastFailure: null };
const QUIET_GAP_MS = 15 * 60_000;

function activityOf(index: Index, threadId: string): ThreadActivity {
  return index.snapshot.activities.get(threadId) ?? EMPTY_ACTIVITY;
}
/** A run's threads, or a work item's: the item and its descendants. */
function membersOf(index: Index, rootId: string): ThreadFacts[] {
  return (index.membership.members.get(rootId) ?? index.itemMembers.get(rootId) ?? []).map((id) => index.byId.get(id)).filter((thread): thread is ThreadFacts => thread !== undefined);
}
function seatOf(index: Index, thread: ThreadFacts) {
  const key = taskKeyIn(thread.title);
  return {
    depth: index.membership.depthOf.get(thread.id) ?? 0,
    title: thread.title,
    taskLabels: key === null ? [] : (index.snapshot.taskLabels.get(key) ?? []),
  };
}
function stepsOf(index: Index, threadId: string): TrailStep[] {
  return index.snapshot.trail.get(threadId)?.steps ?? [];
}

/** Every task key a run's threads name, root first. */
function runKeys(members: readonly ThreadFacts[]): string[] {
  return [...new Set(members.map((thread) => taskKeyIn(thread.title)).filter((key): key is string => key !== null))];
}

/** A run's pull request: an open one first, then merged, then closed; the newest of a kind. */
function pickPr(prs: readonly PrRef[]): PrRef | null {
  const rank = (pr: PrRef) => (pr.state === "open" || pr.state === "draft" ? 0 : pr.state === "merged" ? 1 : 2);
  return [...prs].sort((left, right) => rank(left) - rank(right) || right.number - left.number)[0] ?? null;
}
function prsOf(index: Index, members: readonly ThreadFacts[]): PrRef[] {
  const seen = new Map<string, PrRef>();
  for (const thread of members) {
    const pr = thread.environmentId === null ? undefined : index.snapshot.prs.get(thread.environmentId);
    if (pr !== undefined && (pr.updatedAt ?? 0) >= (seen.get(pr.url)?.updatedAt ?? 0)) seen.set(pr.url, pr);
  }
  return [...seen.values()];
}

/** Why a run waits on you now, and since when when the index knows; null when it does not wait. */
function waitOnYou(index: Index, members: readonly ThreadFacts[]): { reason: string; since: number | null } | null {
  for (const thread of members) {
    const question = activityOf(index, thread.id).questions.find((entry) => entry.end === null);
    if (thread.hasPendingInteraction || question !== undefined) return { reason: `A question in ${thread.title}`, since: question?.start ?? null };
  }
  for (const thread of members) {
    const trail = index.snapshot.trail.get(thread.id);
    if (trail?.needsYou) return { reason: trail.gateSummary === null ? `A Trail gate in ${thread.title}` : `Trail gate: ${trail.gateSummary}`, since: null };
  }
  const keys = new Set(runKeys(members));
  const decision = index.snapshot.openDecisions.find((entry) => keys.has(entry.key) || (entry.parentKey !== null && keys.has(entry.parentKey)));
  return decision === undefined ? null : { reason: `Decision ${decision.key}: ${decision.title}`, since: null };
}

/** The first line of an error, cut to a line's length. */
function firstLine(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

function latestTurnColumn(index: Index, members: readonly ThreadFacts[]): Column | null {
  let latest: { at: number; column: Column } | null = null;
  for (const thread of members) {
    const turn = activityOf(index, thread.id).turns.at(-1);
    if (turn === undefined || (latest !== null && turn.startedAt <= latest.at)) continue;
    latest = { at: turn.startedAt, column: columnFor({ ...seatOf(index, thread), trailStep: stepAt(stepsOf(index, thread.id), turn.startedAt) }) };
  }
  return latest?.column ?? null;
}

/**
 * A thread's last sign of life: its newest turn start or end, request,
 * question or usage limit, or its creation. A working thread counts as moving
 * now unless the service read its newest event (`latestEvents`), since the
 * events inside a turn are not indexed. The thread's own `updatedAt` is not
 * used: BB also bumps it when someone reads, pins or renames the thread.
 */
export function threadMovedAt(index: Index, thread: ThreadFacts): number {
  const at = lastIndexedAt(thread, activityOf(index, thread.id));
  if (!isWorking(thread)) return at;
  const latest = index.snapshot.latestEvents?.get(thread.id);
  return latest === undefined ? index.snapshot.now : Math.max(at, latest);
}

/** The newest moment the index holds for a thread: a turn start or end, a request, a question, a usage limit, or its creation. */
export function lastIndexedAt(thread: Pick<ThreadFacts, "createdAt">, activity: ThreadActivity): number {
  return Math.max(thread.createdAt, activity.latestEventAt ?? 0);
}

/** The run a thread belongs to: its run root, or for a thread under a standing coordinator, its work item. Null for a desk or an unknown thread. */
export function runOfThread(index: Index, threadId: string): string | null {
  const root = index.membership.rootOf.get(threadId);
  if (root === undefined) return null;
  if (threadId === root || !index.standing.has(root)) return root;
  let current = index.byId.get(threadId);
  while (current !== undefined && current.parentId !== root) current = index.byId.get(current.parentId ?? "");
  return current?.id ?? root;
}

function lastActiveAt(index: Index, members: readonly ThreadFacts[]): number {
  let last = 0;
  for (const thread of members) {
    const turn = activityOf(index, thread.id).turns.at(-1);
    last = Math.max(last, turn === undefined ? thread.createdAt : (turn.endedAt ?? index.snapshot.now));
  }
  return last;
}

export function summarize(index: Index, rootId: string): RunSummary | null {
  const root = index.byId.get(rootId);
  const members = membersOf(index, rootId);
  if (root === undefined || members.length === 0) return null;
  const rootActivity = activityOf(index, rootId);
  const stage = latestTurnColumn(index, members);
  const waiting = waitOnYou(index, members);
  const working = members.some(isWorking);
  // A coordinator has no pull request of its own; its work items carry theirs.
  const prs = index.standing.has(rootId) ? [] : prsOf(index, members);
  const pr = pickPr(prs);
  // A pull request in GitHub's merge queue keeps the run in flight after its agents go idle.
  const queued = pr !== null && pr.inMergeQueue && pr.state !== "merged" && pr.state !== "closed";
  const rootFailed = root.status === "error" || rootActivity.turns.at(-1)?.outcome === "failed";
  const taskKey = taskKeyIn(root.title) ?? runKeys(members)[0] ?? null;
  const blocked = taskKey !== null && index.snapshot.blockedKeys.has(taskKey);
  const coordinatorId = index.coordinatorOf.get(rootId);
  const coordinator = coordinatorId === undefined ? undefined : index.byId.get(coordinatorId);
  // A work item is one job for its coordinator, so its child ending cleanly ends
  // the item. A run's lead going idle does not: that is how a blocked run waits.
  const prOpen = pr !== null && (pr.state === "open" || pr.state === "draft");
  const itemEnded = coordinator !== undefined && !prOpen && rootActivity.turns.at(-1)?.outcome === "completed";
  const finished = pr?.state === "merged" || itemEnded;
  const status = runStatus({ waitingOnYou: waiting !== null, running: working || queued, rootFailed, blocked, finished });
  const lastActive = lastActiveAt(index, members);
  const lastEventAt = Math.max(...members.map((thread) => threadMovedAt(index, thread)));
  const outcome = outcomeOf(status, pr, lastEventAt, index.snapshot.now);
  const reviewRounds = members.filter((thread) => activityOf(index, thread.id).turns.length > 0 && columnFor({ ...seatOf(index, thread), trailStep: null }) === "review").length;
  // Failed and Blocked say why in one line and since when, so a pile of them can be read oldest first.
  const failure = rootActivity.lastFailure;
  const note = taskKey === null ? undefined : index.snapshot.blockedNotes.get(taskKey);
  const reason: Record<typeof status, string | null> = {
    waiting: waiting?.reason ?? null,
    running: !working && queued ? `PR #${pr.number} is queued for merge` : stage === null ? null : `Now in ${COLUMN_LABELS[stage]}`,
    failed:
      failure?.error != null && failure.error.trim() !== ""
        ? firstLine(failure.error)
        : root.status === "error"
          ? "The root thread stopped with an error"
          : "The root thread's last turn failed",
    blocked: note !== undefined ? note.line : taskKey === null ? null : `No Blocked: comment on ${taskKey}`,
    complete: completeReason(outcome, pr, reviewRounds),
  };
  const since: Record<typeof status, number | null> = {
    waiting: waiting?.since ?? null,
    running: null,
    failed: failure?.at ?? null,
    blocked: note?.at ?? null,
    complete: outcome === "abandoned" ? lastEventAt : null,
  };
  // When it ended, as far as the index knows: not a merge or close, whose time BB does not report.
  const lastEnd = members.reduce<number | null>((latest, thread) => {
    const end = activityOf(index, thread.id).turns.at(-1)?.endedAt;
    return end == null ? latest : Math.max(latest ?? end, end);
  }, null);
  // A merge or close goes by GitHub's time for it, never the run's last BB event.
  const prEnded = (outcome === "merged" || outcome === "closed") && pr !== null ? (index.snapshot.prEndings?.get(pr.url) ?? null) : null;
  const endedAt = outcome === "ended" ? lastEnd : outcome === "abandoned" ? lastEventAt + ABANDONED_AFTER_MS : prEnded;
  const observed = new Map<string, PrRef>();
  if (!index.standing.has(rootId)) {
    for (const thread of members) {
      const id = thread.environmentId;
      if (id === null) continue;
      const records = index.snapshot.recentTerminalPrs?.get(id) ?? [];
      for (const past of records) observed.set(JSON.stringify([past.url, past.state, past.updatedAt]), past);
    }
    // Fixtures and older snapshots can supply current PRs without an observation history.
    if (!index.snapshot.recentTerminalPrs) {
      for (const pr of prs) if (pr.state === "merged" || pr.state === "closed") observed.set(pr.url, pr);
    }
  }
  return {
    rootId,
    title: root.title,
    taskKey,
    projectId: root.projectId,
    projectName: index.snapshot.projectNames.get(root.projectId) ?? null,
    hostLabel: root.hostId === null ? null : (index.snapshot.hostNames.get(root.hostId) ?? null),
    startedAt: rootActivity.firstRequest?.at ?? root.createdAt,
    lastActiveAt: lastActive,
    lastEventAt,
    starter: coordinator === undefined ? starterOf(root, rootActivity.firstRequest, index.snapshot.desks, index.snapshot.requesters?.get(rootId)) : { kind: "thread", label: coordinator.title },
    status,
    statusReason: reason[status],
    since: since[status],
    failedAt: failure?.at ?? null,
    endedAt,
    terminalPrs: [...observed.values()],
    observedEnding: index.snapshot.observedEndings?.get(rootId) ?? null,
    threadCount: members.length,
    stage,
    pr,
    workItems: index.standing.get(rootId)?.length ?? null,
    live: index.standing.has(rootId) ? coordinatorLive(index, root) : null,
    partOf: coordinator === undefined ? null : { rootId: coordinator.id, title: coordinator.title },
    outcome,
    reviewRounds,
    seats: seatsOf(index, members),
    branch: root.branch,
    requestedBy: requesterOf(index, rootId),
  };
}

/** A standing coordinator idle longer than this is not listed: retired, or waiting on a long gate. */
export const COORDINATOR_LIVE_MS = 60 * 60_000;

function coordinatorLive(index: Index, root: ThreadFacts): boolean {
  if (root.archivedAt !== null) return false;
  if (isWorking(root) || root.hasPendingInteraction) return true;
  return index.snapshot.now - threadMovedAt(index, root) < COORDINATOR_LIVE_MS;
}

function requesterOf(index: Index, rootId: string): RunSummary["requestedBy"] {
  const requester = index.snapshot.requesters?.get(rootId);
  if (requester !== undefined) return { name: requester.name, githubLogin: requester.githubLogin, discordId: requester.discordId ?? null, via: "discord" };
  const fromDiscord = index.byId.get(rootId)?.originPluginId === DISCORD_PLUGIN_ID;
  return fromDiscord && index.snapshot.requestersKnown === false ? { name: null, githubLogin: null, via: "discord" } : null;
}

/**
 * Every pull request a run on this BB made → that run's root: each thread's
 * current pull request and those it was seen to merge or close, not only the
 * one a summary shows. A work item keeps its own; its coordinator has none.
 */
export function prRuns(index: Index): Map<string, string> {
  const result = new Map<string, string>();
  const ids = index.membership.roots.flatMap((root) => [root, ...(index.standing.get(root) ?? [])]);
  for (const rootId of ids) {
    if (index.standing.has(rootId)) continue;
    for (const thread of membersOf(index, rootId)) {
      if (thread.environmentId === null) continue;
      const current = index.snapshot.prs.get(thread.environmentId);
      if (current !== undefined) result.set(current.url, rootId);
      for (const past of index.snapshot.recentTerminalPrs?.get(thread.environmentId) ?? []) result.set(past.url, rootId);
    }
  }
  return result;
}

const OUTCOME_LABELS: Record<RunOutcome, string> = { merged: "Merged", closed: "Closed without merging", failed: "Failed", abandoned: "Abandoned", ended: "Ended" };

/** A stopped run with its pull request still open is abandoned after this long with nothing done. */
export const ABANDONED_AFTER_MS = 7 * 24 * 60 * 60_000;

function outcomeOf(status: RunStatus, pr: PrRef | null, lastActive: number, now: number): RunOutcome | null {
  if (status === "failed") return "failed";
  if (status !== "complete") return null;
  if (pr?.state === "merged") return "merged";
  if (pr?.state === "closed") return "closed";
  if (pr !== null && now - lastActive >= ABANDONED_AFTER_MS) return "abandoned";
  return "ended";
}

function completeReason(outcome: RunOutcome | null, pr: PrRef | null, reviewRounds: number): string | null {
  const rounds = reviewRounds === 0 ? "" : ` after ${reviewRounds} review ${reviewRounds === 1 ? "round" : "rounds"}`;
  if (pr === null) return outcome === "ended" ? "Ended without a pull request" : null;
  if (outcome === "merged") return `PR #${pr.number} merged${rounds}`;
  if (outcome === "closed") return `PR #${pr.number} closed without merging${rounds}`;
  if (outcome === "abandoned") return `PR #${pr.number} left open`;
  return `PR #${pr.number} open, nothing working`;
}

/** The model and effort each agent with a turn last ran on, grouped, the most agents first. */
function seatsOf(index: Index, members: readonly ThreadFacts[]): RunSummary["seats"] {
  const seats = new Map<string, RunSummary["seats"][number]>();
  for (const thread of members) {
    const activity = activityOf(index, thread.id);
    if (activity.turns.length === 0) continue;
    const key = `${activity.model ?? ""}\u0000${activity.reasoning ?? ""}`;
    const seat = seats.get(key) ?? { model: activity.model, reasoning: activity.reasoning, agents: 0 };
    seat.agents += 1;
    seats.set(key, seat);
  }
  return [...seats.values()].sort((left, right) => right.agents - left.agents || (left.model ?? "~").localeCompare(right.model ?? "~"));
}

/** Every run, and each standing coordinator's work items after it. */
export function listRuns(index: Index): RunSummary[] {
  const ids = index.membership.roots.flatMap((root) => [root, ...(index.standing.get(root) ?? [])]);
  return ids.map((id) => summarize(index, id)).filter((run): run is RunSummary => run !== null);
}

export type DetailExtras = {
  verification: readonly VerificationRow[];
  decisions: readonly DecisionTask[];
  screenshots: RunDetail["artifacts"]["screenshots"];
  unavailable: readonly string[];
  tasksPending: boolean;
};

/** Which span of a run the page shows: the latest by default, or the one ending at `until`. */
export type PageView = { until: number | null; threadId: string | null };

/** A run page shows at most one day of a run... */
export const PAGE_SPAN_MS = 24 * 60 * 60_000;
/** ...and at most this many blocks, the newest, whatever the size of the run. */
export const PAGE_MAX_BLOCKS = 300;
const PAGE_MAX_PRS = 30;
const PAGE_MAX_RECEIPTS = 20;

/**
 * A run page, bounded by design: one span of at most a day and
 * PAGE_MAX_BLOCKS blocks, the agents active in it, and the run's latest pull
 * requests and receipts. A standing coordinator with weeks of children costs
 * the same as a small run; `window.earlier` pages back.
 */
export function runDetail(index: Index, rootId: string, extras: DetailExtras, view: PageView = { until: null, threadId: null }): RunDetail | null {
  const summary = summarize(index, rootId);
  if (summary === null) return null;
  const members = membersOf(index, rootId);
  const now = index.snapshot.now;
  const memberIds = new Set(members.map((thread) => thread.id));
  const rows = extras.verification.filter((row) => row.threadId !== null && memberIds.has(row.threadId));
  const endOf = (turn: Turn) => turn.endedAt ?? now;

  // The span ends now, or at `until` when paging back. When nothing happened
  // in the day before that, it moves back to the last activity, so a run that
  // finished last week opens on its last day rather than an empty one.
  let end = Math.min(view.until ?? now, now);
  let lastBefore = Number.NEGATIVE_INFINITY;
  for (const thread of members) {
    for (const turn of activityOf(index, thread.id).turns) if (turn.startedAt < end) lastBefore = Math.max(lastBefore, Math.min(endOf(turn), end));
  }
  for (const row of rows) if (row.startedAt < end) lastBefore = Math.max(lastBefore, Math.min(row.finishedAt ?? now, end));
  if (lastBefore !== Number.NEGATIVE_INFINITY && lastBefore < end - PAGE_SPAN_MS) end = lastBefore;
  const dayStart = end - PAGE_SPAN_MS;
  let nextAfter: number | null = null;
  if (end < now) {
    for (const thread of members) {
      for (const turn of activityOf(index, thread.id).turns) if (turn.startedAt >= end) nextAfter = Math.min(nextAfter ?? Number.POSITIVE_INFINITY, turn.startedAt);
    }
    for (const row of rows) if (row.startedAt >= end) nextAfter = Math.min(nextAfter ?? Number.POSITIVE_INFINITY, row.startedAt);
  }

  // Candidates in the span, newest first; only the kept ones become blocks.
  const candidates: { start: number; make: () => Block }[] = [];
  let earlierExists = false;
  for (const thread of members) {
    const seat = seatOf(index, thread);
    const steps = stepsOf(index, thread.id);
    for (const turn of activityOf(index, thread.id).turns) {
      if (turn.startedAt >= end) continue;
      if (endOf(turn) <= dayStart) earlierExists = true;
      else candidates.push({ start: turn.startedAt, make: () => turnBlock(turn, seat, steps) });
    }
  }
  for (const row of rows) {
    if (row.startedAt >= end) continue;
    if ((row.finishedAt ?? now) <= dayStart) earlierExists = true;
    else candidates.push({ start: row.startedAt, make: () => verificationBlock(row, row.threadId!) });
  }
  candidates.sort((left, right) => right.start - left.start);
  const kept = candidates.slice(0, PAGE_MAX_BLOCKS);
  const clipped = candidates.length - kept.length;
  const since = clipped > 0 ? kept.at(-1)!.start : dayStart;
  const blocks = kept.map((candidate) => candidate.make()).sort((left, right) => left.start - right.start);

  // Agents: the root, whoever had a turn in the span, and whoever works or waits now.
  const activeIn = new Map<string, Map<Column, number>>();
  for (const block of blocks) {
    if (block.kind !== "turn") continue;
    const worked = activeIn.get(block.threadId) ?? new Map<Column, number>();
    worked.set(block.column, (worked.get(block.column) ?? 0) + ((block.end ?? now) - block.start));
    activeIn.set(block.threadId, worked);
  }
  const agents: AgentRow[] = [];
  for (const thread of members) {
    const activity = activityOf(index, thread.id);
    const openQuestion = activity.questions.find((entry) => entry.end === null);
    const trail = index.snapshot.trail.get(thread.id);
    const waiting = thread.hasPendingInteraction || openQuestion !== undefined ? "A question" : trail?.needsYou ? "A Trail gate" : null;
    const worked = activeIn.get(thread.id);
    if (thread.id !== rootId && worked === undefined && waiting === null && !isWorking(thread) && thread.id !== view.threadId) continue;
    const seat = seatOf(index, thread);
    const dominant = [...(worked ?? new Map<Column, number>()).entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? columnFor({ ...seat, trailStep: null });
    agents.push({
      threadId: thread.id,
      parentId: thread.parentId,
      depth: seat.depth,
      title: thread.title,
      column: dominant,
      providerId: thread.providerId,
      model: activity.model,
      reasoning: activity.reasoning,
      permission: activity.permission,
      status: thread.status,
      turns: activity.turns.length,
      workedMs: activity.turns.reduce((sum, turn) => sum + (endOf(turn) - turn.startedAt), 0),
      startedAt: thread.createdAt,
      lastActiveAt: activity.turns.at(-1)?.endedAt ?? (activity.turns.length > 0 ? now : thread.createdAt),
      waiting,
    });
  }

  const prs = prsOf(index, members).sort((left, right) => right.number - left.number);
  const signals = waitSignals({
    activities: members.map((thread) => activityOf(index, thread.id)),
    trailSteps: members.flatMap((thread) => stepsOf(index, thread.id)),
    decisions: extras.decisions,
    verification: rows,
    inMergeQueueSince: prs.some((pr) => pr.inMergeQueue) ? summary.lastActiveAt : null,
  }).filter((signal) => (signal.end ?? now) > since && signal.start < (nextAfter ?? end));
  const settled = summary.status === "complete" || summary.status === "failed";
  // A span that ends before now also collapses the quiet stretch up to the
  // next activity after it, so spans loaded one after another join with no
  // open seam between them.
  const busy = nextAfter === null ? blocks : [...blocks, { start: nextAfter, end: nextAfter }];
  const gaps = idleGaps(busy, signals, { minGapMs: QUIET_GAP_MS, now, trailing: !settled && view.until === null && end === now });

  const root = index.byId.get(rootId)!;
  const metadata: RunDetail["metadata"] = [
    { label: summary.partOf === null ? "Root thread" : "Work item thread", value: rootId, mono: true },
    ...(summary.partOf === null ? [] : [{ label: "Part of", value: summary.partOf.title, mono: false }]),
    { label: "Started by", value: summary.starter.label, mono: false },
    { label: "Project", value: summary.projectName ?? root.projectId, mono: false },
    { label: "Machine", value: summary.hostLabel ?? "Unknown", mono: false },
    { label: "Branch", value: root.branch ?? "None", mono: true },
    { label: "Task", value: runKeys(members).slice(0, 12).join(", ") || "None", mono: true },
    { label: "Threads", value: String(members.length), mono: true },
    { label: "Seats", value: summary.seats.map((seat) => [seat.model ?? "unknown model", seat.reasoning, `x${seat.agents}`].filter(Boolean).join(" ")).join(", ") || "None yet", mono: true },
    { label: "Outcome", value: summary.outcome === null ? "Not ended" : `${OUTCOME_LABELS[summary.outcome]}, ${summary.reviewRounds} review ${summary.reviewRounds === 1 ? "round" : "rounds"}`, mono: false },
    { label: "Created", value: new Date(root.createdAt).toISOString(), mono: true },
  ];
  return {
    summary,
    now,
    agents,
    blocks,
    gaps,
    artifacts: { prs: prs.slice(0, PAGE_MAX_PRS), receipts: receiptSessions(extras.verification).slice(0, PAGE_MAX_RECEIPTS), screenshots: extras.screenshots },
    metadata,
    unavailable: [...extras.unavailable],
    window: {
      since,
      until: end,
      latest: view.until === null,
      earlier: earlierExists || clipped > 0 ? since : null,
      clipped,
      quietAgents: members.length - agents.length,
    },
    tasksPending: extras.tasksPending,
    conversation: null,
  };
}

/** The threads and task keys a run page's extras are read for: the root and the agents of its latest span. */
export function pageScope(index: Index, rootId: string, limits: { threads: number; keys: number }): { threadIds: string[]; keys: string[] } | null {
  const detail = runDetail(index, rootId, { verification: [], decisions: [], screenshots: [], unavailable: [], tasksPending: false });
  if (detail === null) return null;
  const agents = [...detail.agents].sort((left, right) => (left.threadId === rootId ? -1 : right.threadId === rootId ? 1 : right.lastActiveAt - left.lastActiveAt));
  const keys = [...new Set([detail.summary.taskKey, ...agents.map((agent) => taskKeyIn(agent.title))].filter((key): key is string => key !== null))];
  return { threadIds: agents.slice(0, limits.threads).map((agent) => agent.threadId), keys: keys.slice(0, limits.keys) };
}
