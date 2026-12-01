// Run rows and run pages, assembled from the index and the outside facts the
// server gathered (desks, Trail, Tasks, pull requests). Pure: the server
// passes everything in, so tests can build any run from fixtures.
import { columnFor } from "./columns";
import { COLUMN_LABELS, type Column, type ThreadActivity, type ThreadFacts, type VerificationRow } from "./model";
import { groupRuns, isWorking, runStatus, starterOf, taskKeyIn, type Desk, type RunMembership } from "./runs";
import { idleGaps, stepAt, turnBlock, verificationBlock, type Block } from "./timeline";
import { receiptSessions } from "./verification";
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
  /** Environment id → its pull request, when the PR status plugin knows one. */
  prs: ReadonlyMap<string, PrRef>;
  /** Task key → its label names, lowercased, for the column function. */
  taskLabels: ReadonlyMap<string, readonly string[]>;
};

export type Index = { snapshot: Snapshot; membership: RunMembership; byId: Map<string, ThreadFacts> };

export function buildIndex(snapshot: Snapshot): Index {
  return {
    snapshot,
    membership: groupRuns(snapshot.threads, snapshot.desks),
    byId: new Map(snapshot.threads.map((thread) => [thread.id, thread])),
  };
}

const EMPTY_ACTIVITY: ThreadActivity = { turns: [], firstRequest: null, questions: [], usageLimits: [], model: null, reasoning: null };
const QUIET_GAP_MS = 15 * 60_000;

function activityOf(index: Index, threadId: string): ThreadActivity {
  return index.snapshot.activities.get(threadId) ?? EMPTY_ACTIVITY;
}
function membersOf(index: Index, rootId: string): ThreadFacts[] {
  return (index.membership.members.get(rootId) ?? []).map((id) => index.byId.get(id)).filter((thread): thread is ThreadFacts => thread !== undefined);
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
  const seen = new Map<number, PrRef>();
  for (const thread of members) {
    const pr = thread.environmentId === null ? undefined : index.snapshot.prs.get(thread.environmentId);
    if (pr !== undefined) seen.set(pr.number, pr);
  }
  return [...seen.values()];
}

/** Why a run waits on Peter now, or null. */
function peterWait(index: Index, members: readonly ThreadFacts[]): string | null {
  for (const thread of members) {
    const question = activityOf(index, thread.id).questions.find((entry) => entry.end === null);
    if (thread.hasPendingInteraction || question !== undefined) return `A question in ${thread.title}`;
  }
  for (const thread of members) {
    const trail = index.snapshot.trail.get(thread.id);
    if (trail?.needsYou) return trail.gateSummary === null ? `A Trail gate in ${thread.title}` : `Trail gate: ${trail.gateSummary}`;
  }
  const keys = new Set(runKeys(members));
  const decision = index.snapshot.openDecisions.find((entry) => keys.has(entry.key) || (entry.parentKey !== null && keys.has(entry.parentKey)));
  return decision === undefined ? null : `Decision ${decision.key}: ${decision.title}`;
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
  const waiting = peterWait(index, members);
  const working = members.some(isWorking);
  const pr = pickPr(prsOf(index, members));
  // A pull request in GitHub's merge queue keeps the run in flight after its agents go idle.
  const queued = pr !== null && pr.inMergeQueue && pr.state !== "merged" && pr.state !== "closed";
  const rootFailed = root.status === "error" || rootActivity.turns.at(-1)?.outcome === "failed";
  const taskKey = taskKeyIn(root.title) ?? runKeys(members)[0] ?? null;
  const blocked = taskKey !== null && index.snapshot.blockedKeys.has(taskKey);
  const status = runStatus({ waitingOnPeter: waiting !== null, running: working || queued, rootFailed, blocked });
  const reason: Record<typeof status, string | null> = {
    waiting,
    running: !working && queued ? `PR #${pr.number} is queued for merge` : stage === null ? null : `Now in ${COLUMN_LABELS[stage]}`,
    failed: root.status === "error" ? "The root thread stopped with an error" : "The root thread's last turn failed",
    blocked: taskKey === null ? null : `${taskKey} is labelled blocked`,
    complete: pr?.state === "merged" ? `PR #${pr.number} merged` : null,
  };
  return {
    rootId,
    title: root.title,
    taskKey,
    projectId: root.projectId,
    projectName: index.snapshot.projectNames.get(root.projectId) ?? null,
    hostLabel: root.hostId === null ? null : (index.snapshot.hostNames.get(root.hostId) ?? null),
    startedAt: rootActivity.firstRequest?.at ?? root.createdAt,
    lastActiveAt: lastActiveAt(index, members),
    starter: starterOf(root, rootActivity.firstRequest, index.snapshot.desks),
    status,
    statusReason: reason[status],
    threadCount: members.length,
    stage,
    pr,
  };
}

export function listRuns(index: Index): RunSummary[] {
  return index.membership.roots.map((root) => summarize(index, root)).filter((run): run is RunSummary => run !== null);
}

export type DetailExtras = {
  verification: readonly VerificationRow[];
  decisions: readonly DecisionTask[];
  screenshots: RunDetail["artifacts"]["screenshots"];
  unavailable: readonly string[];
};

export function runDetail(index: Index, rootId: string, extras: DetailExtras): RunDetail | null {
  const summary = summarize(index, rootId);
  if (summary === null) return null;
  const members = membersOf(index, rootId);
  const now = index.snapshot.now;
  const blocks: Block[] = [];
  const agents: AgentRow[] = [];
  for (const thread of members) {
    const activity = activityOf(index, thread.id);
    const seat = seatOf(index, thread);
    const steps = stepsOf(index, thread.id);
    const worked = new Map<Column, number>();
    for (const turn of activity.turns) {
      const block = turnBlock(turn, seat, steps);
      blocks.push(block);
      worked.set(block.column, (worked.get(block.column) ?? 0) + ((block.end ?? now) - block.start));
    }
    const dominant = [...worked.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? columnFor({ ...seat, trailStep: null });
    const openQuestion = activity.questions.find((entry) => entry.end === null);
    const trail = index.snapshot.trail.get(thread.id);
    agents.push({
      threadId: thread.id,
      parentId: thread.parentId,
      depth: seat.depth,
      title: thread.title,
      column: dominant,
      providerId: thread.providerId,
      model: activity.model,
      reasoning: activity.reasoning,
      status: thread.status,
      turns: activity.turns.length,
      workedMs: [...worked.values()].reduce((sum, value) => sum + value, 0),
      startedAt: thread.createdAt,
      lastActiveAt: activity.turns.at(-1)?.endedAt ?? (activity.turns.length > 0 ? now : thread.createdAt),
      waiting: thread.hasPendingInteraction || openQuestion !== undefined ? "A question" : trail?.needsYou ? "A Trail gate" : null,
    });
  }
  const memberIds = new Set(members.map((thread) => thread.id));
  const rows = extras.verification.filter((row) => row.threadId !== null && memberIds.has(row.threadId));
  for (const row of rows) blocks.push(verificationBlock(row, row.threadId!));
  blocks.sort((left, right) => left.start - right.start);

  const prs = prsOf(index, members);
  const signals = waitSignals({
    activities: members.map((thread) => activityOf(index, thread.id)),
    trailSteps: members.flatMap((thread) => stepsOf(index, thread.id)),
    decisions: extras.decisions,
    verification: rows,
    inMergeQueueSince: prs.some((pr) => pr.inMergeQueue) ? summary.lastActiveAt : null,
  });
  const settled = summary.status === "complete" || summary.status === "failed";
  const gaps = idleGaps(blocks, signals, { minGapMs: QUIET_GAP_MS, now, trailing: !settled });

  const root = index.byId.get(rootId)!;
  const models = [...new Set(agents.map((agent) => agent.model).filter((model): model is string => model !== null))];
  const metadata: RunDetail["metadata"] = [
    { label: "Root thread", value: rootId, mono: true },
    { label: "Started by", value: summary.starter.label, mono: false },
    { label: "Project", value: summary.projectName ?? root.projectId, mono: false },
    { label: "Machine", value: summary.hostLabel ?? "Unknown", mono: false },
    { label: "Branch", value: root.branch ?? "None", mono: true },
    { label: "Task", value: runKeys(members).join(", ") || "None", mono: true },
    { label: "Threads", value: String(members.length), mono: true },
    { label: "Models", value: models.join(", ") || "Unknown", mono: true },
    { label: "Created", value: new Date(root.createdAt).toISOString(), mono: true },
  ];
  return {
    summary,
    now,
    agents,
    blocks,
    gaps,
    artifacts: { prs, receipts: receiptSessions(rows), screenshots: extras.screenshots },
    metadata,
    unavailable: [...extras.unavailable],
  };
}
