// Which threads make a run, who started it, and where it stands.
//
// A run is a root thread plus its descendants. Bots keep long-lived
// desk threads (Chief, Builder, Merge) that start work as their children, so a
// desk is not a run: each child of a desk is the root of its own run, started
// by that desk.
import type { RunStatus, Starter, ThreadActivity, ThreadFacts } from "./model";

export type Desk = { threadId: string; botName: string };

export type RunMembership = {
  /** Run roots, newest first. */
  roots: string[];
  /** Every thread in a run → its run's root. Desks are in no run. */
  rootOf: Map<string, string>;
  /** Depth below the run root: 0 for the root. */
  depthOf: Map<string, number>;
  /** Run root → its threads, root first, then by creation time. */
  members: Map<string, string[]>;
};

export function groupRuns(threads: readonly ThreadFacts[], desks: ReadonlyMap<string, Desk>): RunMembership {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const isRoot = (thread: ThreadFacts) =>
    thread.parentId === null || !byId.has(thread.parentId) || desks.has(thread.parentId);
  const rootOf = new Map<string, string>();
  const depthOf = new Map<string, number>();
  /** Walks up to the run root or to a thread already placed, then places the walked chain below it. */
  const resolve = (thread: ThreadFacts): void => {
    const chain: ThreadFacts[] = [];
    const seen = new Set<string>();
    let anchor: { root: string; depth: number } | null = null;
    let current: ThreadFacts | undefined = thread;
    while (current !== undefined) {
      const placed = rootOf.get(current.id);
      if (placed !== undefined) {
        anchor = { root: placed, depth: depthOf.get(current.id) ?? 0 };
        break;
      }
      if (seen.has(current.id)) return; // a parent cycle: leave these threads out
      seen.add(current.id);
      chain.push(current);
      if (isRoot(current)) {
        anchor = { root: current.id, depth: -1 };
        break;
      }
      current = byId.get(current.parentId ?? "");
    }
    if (anchor === null) return;
    let depth = anchor.depth;
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      depth += 1;
      rootOf.set(chain[index]!.id, anchor.root);
      depthOf.set(chain[index]!.id, depth);
    }
  };
  for (const thread of threads) {
    if (!desks.has(thread.id)) resolve(thread);
  }
  const members = new Map<string, string[]>();
  for (const thread of [...threads].sort((left, right) => left.createdAt - right.createdAt)) {
    const root = rootOf.get(thread.id);
    if (root === undefined) continue;
    const list = members.get(root) ?? [];
    if (thread.id === root) list.unshift(thread.id);
    else list.push(thread.id);
    members.set(root, list);
  }
  const roots = [...members.keys()].sort((left, right) => (byId.get(right)?.createdAt ?? 0) - (byId.get(left)?.createdAt ?? 0));
  return { roots, rootOf, depthOf, members };
}

/** The Discord plugin: its start gate is intake, whether the request was typed in Discord or sent with its `start` command. */
export const DISCORD_PLUGIN_ID = "discord-notifications";

/**
 * Who started a run: the desk that is its parent, a parent thread the index
 * does not hold, an automation, the person the Discord plugin's start record
 * names (a request typed in Discord or sent with its `start` command), or
 * "Outside intake" when a person's first message started it some other way:
 * in BB, or over BB's MCP endpoint (NM-3933). Such a start passed no start
 * gate and has no ledger row; the Discord plugin counts them.
 */
export function starterOf(
  root: Pick<ThreadFacts, "parentId" | "originPluginId">,
  firstRequest: ThreadActivity["firstRequest"],
  desks: ReadonlyMap<string, Desk>,
  requester: { name: string | null } | undefined = undefined,
): Starter {
  if (root.parentId !== null) {
    const desk = desks.get(root.parentId);
    if (desk !== undefined) return { kind: "desk", label: `${desk.botName} desk` };
    return { kind: "thread", label: "A parent thread" };
  }
  if (root.originPluginId === "automations" || firstRequest?.requester === "automation") return { kind: "automation", label: "Automation" };
  if (root.originPluginId === DISCORD_PLUGIN_ID && requester?.name) return { kind: "person", label: requester.name };
  if (root.originPluginId !== DISCORD_PLUGIN_ID && firstRequest?.requester === "you") return { kind: "outside", label: "Outside intake" };
  return { kind: "unknown", label: "Unknown" };
}

/** What a run's status reads from. Each flag covers every thread in the run. */
export type StatusFacts = {
  /** A question, a Trail gate or an open decision task is waiting for you. */
  waitingOnYou: boolean;
  /** At least one thread is working now. */
  running: boolean;
  /** The root thread is in error, or its last turn failed. */
  rootFailed: boolean;
  /** The run's task is open and carries the `blocked` label. A done or canceled task never does. */
  blocked: boolean;
  /**
   * The run's own work is done: its pull request merged, or it is a work item
   * whose child ended its last turn with no pull request still open.
   */
  finished: boolean;
};

/**
 * One status per run. Your attention comes first, then live work. A run's
 * own state wins over its task's label: a finished run reads complete even
 * under a `blocked` task, so Blocked counts only unfinished work.
 */
export function runStatus(facts: StatusFacts): RunStatus {
  if (facts.waitingOnYou) return "waiting";
  if (facts.running) return "running";
  if (facts.rootFailed) return "failed";
  if (facts.blocked && !facts.finished) return "blocked";
  return "complete";
}

const WORKING_STATUSES = new Set(["active", "pending", "starting"]);
export function isWorking(thread: Pick<ThreadFacts, "status">): boolean {
  return WORKING_STATUSES.has(thread.status);
}

/** The first task key in a title, such as NM-3430 in "Build the Factory plugin (NM-3430)". */
export function taskKeyIn(title: string): string | null {
  return /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/.exec(title)?.[1] ?? null;
}

/** "thr_k6a3perpsj" out of a worktree name such as "nm-3371-thr_k6a3perpsj". */
export function threadIdIn(text: string): string | null {
  return /\b(thr_[a-z0-9]{10})\b/.exec(text)?.[1] ?? null;
}
