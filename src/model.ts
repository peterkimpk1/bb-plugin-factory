// The run index's domain types. Everything here is plain data: the indexer
// fills it from BB, the pure modules derive runs from it, and the RPC sends it
// to the page.

import type { TokenCounts } from "./pricing";

export const COLUMNS = ["lead", "build", "review", "qualify"] as const;
export type Column = (typeof COLUMNS)[number];
export const COLUMN_LABELS: Record<Column, string> = {
  lead: "Lead",
  build: "Build",
  review: "Review",
  qualify: "Qualify and merge",
};

/** One BB thread as the index stores it, from `threads.list`. */
export type ThreadFacts = {
  id: string;
  parentId: string | null;
  projectId: string;
  environmentId: string | null;
  providerId: string;
  title: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  originPluginId: string | null;
  branch: string | null;
  hostId: string | null;
  hasPendingInteraction: boolean;
  /** The thread this one was forked from; absent in facts stored before forks were read. */
  sourceThreadId?: string | null;
};

/** Who asked for a turn. */
export const REQUESTERS = ["you", "agent", "system", "automation", "notification"] as const;
export type Requester = (typeof REQUESTERS)[number];

/** A thread event the index keeps, cut down to the fields it reads. */
export type SlimEvent =
  | { seq: number; at: number; type: "request"; requester: Requester; model: string | null; reasoning: string | null; permission?: string | null; senderThreadId?: string | null; seat?: string | null; text: string }
  /** A turn began. A provider's native child turn names the parent's tool call that started it. */
  | { seq: number; at: number; type: "turn-started"; turnId?: string; parentToolCallId?: string }
  | { seq: number; at: number; type: "turn-completed"; outcome: TurnOutcome; error: string | null }
  | { seq: number; at: number; type: "interaction"; interactionId: string; status: string; kind: string; prompt: string }
  | { seq: number; at: number; type: "usage-limit"; until: number | null; detail: string }
  /**
   * BB's token totals for a provider session (`sessionId`), with `last`, the
   * call that brought them there. What a total adds up depends on the
   * provider (src/spending.ts): Claude Code's counts the calls since the
   * provider run (`runId`, "da8ddec1ea" of turn "da8ddec1ea-t3") began;
   * Codex's keeps growing across runs. BB keeps only the latest report per
   * thread, so the index keeps each one it reads. `cacheTtlMs` is the prompt
   * cache's lifetime, when the provider says.
   */
  | ({
      seq: number;
      at: number;
      type: "token-usage";
      cacheTtlMs: number | null;
      turnId?: string | null;
      runId?: string | null;
      sessionId?: string | null;
      last?: TokenCounts | null;
    } & TokenCounts)
  /** The provider's session id for the thread, from `thread/identity`: where its transcript is. */
  | { seq: number; at: number; type: "identity"; sessionId: string };

export type TurnOutcome = "completed" | "failed" | "interrupted";

/** One turn of one thread. `endedAt` is null while it runs. */
export type Turn = {
  threadId: string;
  startSeq: number;
  startedAt: number;
  endedAt: number | null;
  /** The sequence of the event that ended it; null while it runs. */
  endSeq: number | null;
  outcome: TurnOutcome | "running";
  requester: Requester;
  model: string | null;
  reasoning: string | null;
};

export type Interval = { start: number; end: number | null };

/** What a thread's events say, derived on read. */
export type ThreadActivity = {
  turns: Turn[];
  latestEventAt: number | null;
  firstRequest: { at: number; requester: Requester; text: string } | null;
  questions: (Interval & { prompt: string })[];
  usageLimits: (Interval & { detail: string })[];
  model: string | null;
  reasoning: string | null;
  /** The permission mode of the thread's latest request, such as "full"; null when no request said. */
  permission: string | null;
  /** The thread's latest failed turn: when it ended and the error it reported, if any. */
  lastFailure: { at: number; error: string | null } | null;
};

/** One verification command from the per-project verification command. */
export type VerificationRow = {
  commandId: string;
  sessionId: string;
  threadId: string | null;
  worktree: string;
  requirement: string;
  script: string;
  headSha: string;
  hostLabel: string | null;
  startedAt: number;
  finishedAt: number | null;
  status: string;
  leaseWaitMs: number | null;
  sessionStatus: string;
  superseded: boolean;
  /** How the row reached a run, set when it is read for one: its worktree names a run thread, or its commit is on a run's pull request. */
  matchedBy?: "worktree" | "head";
};

export const WAIT_REASONS = ["question", "gate", "decision", "usage-limit", "lease", "merge-queue"] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];

/** Something that explains why a run sat idle, over a stretch of time. */
export type WaitSignal = Interval & { reason: WaitReason; detail: string };

export const RUN_STATUSES = ["waiting", "running", "failed", "blocked", "complete"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  waiting: "Waiting on you",
  running: "Running",
  failed: "Failed",
  blocked: "Blocked",
  complete: "Complete",
};

/**
 * How a run that stopped ended. Merged and closed come from its pull request;
 * abandoned is a stopped run whose pull request is still open after a week
 * with nothing done; ended is any other stop. A run still in flight, waiting
 * or blocked has no outcome yet.
 */
export const RUN_OUTCOMES = ["merged", "closed", "failed", "abandoned", "ended"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** `outside`: a person started it outside intake (NM-3933); `person`: intake names who asked. */
export type StarterKind = "outside" | "person" | "automation" | "desk" | "thread" | "unknown";
export type Starter = { kind: StarterKind; label: string };
