// The check-ins' facts, joined to the index in the service: open decisions
// with the run that asked, in-progress tasks with each attached thread's last
// sign of life and any wake gate that wakes one of them, and task status
// changes with their run. The page selects from what this returns
// (src/checkins.ts). The parsers for what BB Tasks and Automations write live
// here too, so the tests pin them.
import type { CheckIns, Decision, RunSummary, StatusMove, WatchedTask } from "./contract";
import { isWorking } from "./runs";
import { runOfThread, threadMovedAt, type Index } from "./view";

/** Metadata for an attached thread outside the Runs list, from a direct BB read. */
export type AttachmentState = { live: boolean; archived: boolean; deleted: boolean; movedAt: number; projectId: string | null };

/** What the service read from BB Tasks and Automations, before it meets the index. */
export type TaskFacts = {
  missingThreads?: ReadonlyMap<string, AttachmentState>;
  decisions: readonly {
    key: string;
    title: string;
    labels: readonly string[];
    dueDate: string | null;
    createdAt: number;
    parentKey: string | null;
    /** The thread its `Asker:` line names. */
    asker: string | null;
  }[];
  inProgress: readonly {
    key: string;
    title: string;
    updatedAt: number;
    /** From BB Tasks: each attached thread, its live status there and when that row last changed. */
    threads: readonly { threadId: string; title: string; liveStatus: string; updatedAt: number }[];
  }[];
  /** Enabled automations, or null when they could not be read. */
  gates: readonly { name: string; mode: "script" | "agent"; targetThreadId: string | null }[] | null;
  /** False when some task's gates had nowhere to be read from; its gate is then unknown. */
  gatesComplete?: boolean;
  /** When the oldest automations list behind `gates` was read; null when none was read. */
  gatesCheckedAt?: number | null;
  statusMoves: readonly Omit<StatusMove, "runRootId">[];
};

/**
 * A task's `Asker:` line names the thread that asked for the decision. A
 * handoff appends a new line, and answers go to the last one, so the last
 * line that names a thread wins.
 */
const ASKER = /^[ \t>*_-]*Asker\**:\**[ \t]*`?(thr_[a-z0-9]+)\b/gim;
export function askerIn(description: string): string | null {
  let asker: string | null = null;
  for (const match of description.matchAll(ASKER)) asker = match[1]!;
  return asker;
}

/**
 * A status change as BB Tasks writes it, one system comment each: "Status
 * changed to In review by Peter Kim" when a person or agent moves the task,
 * "Status changed to In Progress · dispatched to Builder" when a dispatch does.
 */
const MOVED_BY = /^Status changed to (.+?) by (.+)$/;
const DISPATCHED = /^Status changed to (.+?)\s*\u00b7\s*dispatched to (.+)$/;
export function statusChangeIn(body: string): { to: string; by: string | null; dispatchedTo: string | null } | null {
  const text = body.trim();
  const dispatched = DISPATCHED.exec(text);
  if (dispatched !== null) return { to: dispatched[1]!.trim(), by: null, dispatchedTo: dispatched[2]!.trim() };
  const moved = MOVED_BY.exec(text);
  return moved === null ? null : { to: moved[1]!.trim(), by: moved[2]!.trim(), dispatchedTo: null };
}

/**
 * The thread a gate wakes: the thread it re-prompts, or for a script gate the
 * one its name starts with (`Wake thr_X: task-done NM-12`). The rest of the
 * name is the gate's condition, which it waits on and does not wake.
 */
const WAKE = /^\s*Wake\s+(thr_[a-z0-9]+):/;
export function gateRecipient(gate: { name: string; mode: "script" | "agent"; targetThreadId: string | null }): string | null {
  return gate.mode === "script" ? WAKE.exec(gate.name)?.[1] ?? null : gate.targetThreadId;
}

/** The first gate that wakes one of the task's threads. A gate whose condition names the task does not count. */
export function gateFor(threadIds: ReadonlySet<string>, gates: TaskFacts["gates"]): string | null {
  if (gates === null) return null;
  for (const gate of gates) {
    const recipient = gateRecipient(gate);
    if (recipient !== null && threadIds.has(recipient)) return gate.name;
  }
  return null;
}

export function buildCheckIns(index: Index, runs: readonly RunSummary[], facts: TaskFacts): CheckIns {
  // A key's run: a run that is not a coordinator, the newest first.
  const byKey = new Map<string, RunSummary>();
  for (const run of runs) {
    if (run.taskKey === null || run.workItems !== null) continue;
    const known = byKey.get(run.taskKey);
    if (known === undefined || run.startedAt > known.startedAt) byKey.set(run.taskKey, run);
  }
  const runOfKey = (key: string | null) => (key === null ? null : (byKey.get(key)?.rootId ?? null));

  const decisions: Decision[] = facts.decisions.map((task) => ({
    key: task.key,
    title: task.title,
    labels: [...task.labels],
    dueDate: task.dueDate,
    createdAt: task.createdAt,
    runRootId: (task.asker === null ? null : runOfThread(index, task.asker)) ?? runOfKey(task.parentKey) ?? runOfKey(task.key),
  }));

  const inProgress: WatchedTask[] = facts.inProgress.flatMap((task) => {
    const threads: WatchedTask["threads"] = [];
    for (const attached of task.threads) {
      const thread = index.byId.get(attached.threadId);
      if (thread === undefined) {
        const resolved = facts.missingThreads?.get(attached.threadId);
        if (!resolved) return [];
        threads.push({
          threadId: attached.threadId, title: attached.title, live: resolved.live, archived: resolved.archived,
          ...(resolved.deleted ? { deleted: true } : {}), movedAt: Math.max(resolved.movedAt, attached.updatedAt),
        });
      } else {
        threads.push({
          threadId: thread.id,
          title: thread.title,
          live: thread.archivedAt === null && (isWorking(thread) || thread.hasPendingInteraction),
          archived: thread.archivedAt !== null,
          movedAt: Math.max(attached.updatedAt, threadMovedAt(index, thread)),
        });
      }
    }
    const newest = [...threads].sort((left, right) => right.movedAt - left.movedAt).map((thread) => runOfThread(index, thread.threadId)).find((id) => id !== null);
    return {
      key: task.key,
      title: task.title,
      updatedAt: task.updatedAt,
      threads,
      gate: gateFor(new Set(threads.filter((thread) => !thread.archived && !thread.deleted).map((thread) => thread.threadId)), facts.gates),
      runRootId: newest ?? runOfKey(task.key),
    };
  });

  return {
    decisions,
    inProgress,
    statusMoves: facts.statusMoves.map((move) => ({ ...move, runRootId: runOfKey(move.key) })),
    gatesKnown: facts.gates !== null && facts.gatesComplete !== false,
    gatesCheckedAt: facts.gates === null ? null : (facts.gatesCheckedAt ?? null),
  };
}
