// The check-ins' facts, joined to the index in the service: open decisions
// with the run that asked, in-progress tasks with each attached thread's last
// sign of life and any wake gate that names them, and task status changes
// with their run. The page selects from what this returns (src/checkins.ts).
import type { CheckIns, Decision, RunSummary, StatusMove, WatchedTask } from "./contract";
import { isWorking } from "./runs";
import { runOfThread, threadMovedAt, type Index } from "./view";

/** What the service read from BB Tasks and Automations, before it meets the index. */
export type TaskFacts = {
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
  gates: readonly { name: string; targetThreadId: string | null }[] | null;
  /** False when some task's gates had nowhere to be read from; its gate is then unknown. */
  gatesComplete?: boolean;
  statusMoves: readonly Omit<StatusMove, "runRootId">[];
};

const THREAD_ID = /\bthr_[a-z0-9]+\b/g;

/** The first gate that names the task's key or one of its threads, in its name or as its target. */
export function gateFor(key: string, threadIds: ReadonlySet<string>, gates: TaskFacts["gates"]): string | null {
  if (gates === null) return null;
  const named = new RegExp(`(?<![A-Za-z0-9-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9])`);
  for (const gate of gates) {
    if (named.test(gate.name)) return gate.name;
    if (gate.targetThreadId !== null && threadIds.has(gate.targetThreadId)) return gate.name;
    for (const match of gate.name.matchAll(THREAD_ID)) if (threadIds.has(match[0])) return gate.name;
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

  const inProgress: WatchedTask[] = facts.inProgress.map((task) => {
    const threads = task.threads.map((attached) => {
      const thread = index.byId.get(attached.threadId);
      // Every unarchived thread is indexed, so one the index lacks was archived
      // long ago or deleted; BB Tasks' row says when it last changed.
      if (thread === undefined) return { threadId: attached.threadId, title: attached.title, live: false, archived: true, movedAt: attached.updatedAt };
      return {
        threadId: thread.id,
        title: thread.title,
        live: thread.archivedAt === null && (isWorking(thread) || thread.hasPendingInteraction),
        archived: thread.archivedAt !== null,
        movedAt: threadMovedAt(index, thread),
      };
    });
    const newest = [...threads].sort((left, right) => right.movedAt - left.movedAt).map((thread) => runOfThread(index, thread.threadId)).find((id) => id !== null);
    return {
      key: task.key,
      title: task.title,
      updatedAt: task.updatedAt,
      threads,
      gate: gateFor(task.key, new Set(threads.map((thread) => thread.threadId)), facts.gates),
      runRootId: newest ?? runOfKey(task.key),
    };
  });

  return {
    decisions,
    inProgress,
    statusMoves: facts.statusMoves.map((move) => ({ ...move, runRootId: runOfKey(move.key) })),
    gatesKnown: facts.gates !== null && facts.gatesComplete !== false,
  };
}
