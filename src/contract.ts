// The RPC contract between server.ts and the pages. Every method reads; none
// writes to BB, GitHub or Tasks. `dashboard_refresh` runs the project's
// configured metrics command, which Peter sets in the plugin settings.
import type { defineRpcContract as DefineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { COLUMNS, RUN_OUTCOMES, RUN_STATUSES, WAIT_REASONS } from "./model";

// The app bundle cannot import the SDK root, and defineRpcContract is an
// identity function; keep its typing through a type-only import.
const defineRpcContract = ((contract: unknown) => contract) as typeof DefineRpcContract;

const columnSchema = z.enum(COLUMNS);
const starterSchema = z.object({
  kind: z.enum(["peter", "automation", "desk", "thread", "unknown"]),
  label: z.string(),
});
export const prRefSchema = z.object({
  number: z.number(),
  url: z.string(),
  title: z.string(),
  state: z.enum(["draft", "open", "merged", "closed"]),
  inMergeQueue: z.boolean(),
  /** The pull request's hosted checks on GitHub, from BB's PR status; null when it has not reported them. */
  checks: z
    .object({ state: z.enum(["passing", "failing", "pending", "no_checks", "unknown"]), total: z.number(), passed: z.number(), failed: z.number(), pending: z.number() })
    .nullable(),
});
export type PrRef = z.infer<typeof prRefSchema>;

export const runSummarySchema = z.object({
  rootId: z.string(),
  title: z.string(),
  taskKey: z.string().nullable(),
  projectId: z.string(),
  projectName: z.string().nullable(),
  hostLabel: z.string().nullable(),
  startedAt: z.number(),
  lastActiveAt: z.number(),
  starter: starterSchema,
  status: z.enum(RUN_STATUSES),
  /**
   * One line on why: "A question in Build the Factory plugin", "Now in Review";
   * for a failed run its last error, for a blocked one its latest `Blocked:` comment.
   */
  statusReason: z.string().nullable(),
  /** When the run entered its status, when known: the question, the failure, the `Blocked:` comment. */
  since: z.number().nullable(),
  threadCount: z.number(),
  /** The column of the latest turn. */
  stage: columnSchema.nullable(),
  pr: prRefSchema.nullable(),
  /**
   * A standing coordinator, such as the merge queue thread, starts work as its
   * children for weeks. Its children are listed as work items, each with its
   * own status and pull request; this is how many it has.
   */
  workItems: z.number().nullable(),
  /** For a work item: the standing coordinator it belongs to. */
  partOf: z.object({ rootId: z.string(), title: z.string() }).nullable(),
  /** How the run ended; null while it is in flight, waiting or blocked. */
  outcome: z.enum(RUN_OUTCOMES).nullable(),
  /** Agents that worked in the Review column: one per review round. */
  reviewRounds: z.number(),
  /** The model and effort the run's agents last ran on, the most agents first. */
  seats: z.array(z.object({ model: z.string().nullable(), reasoning: z.string().nullable(), agents: z.number() })),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

/** Which outside sources answered on the last pass; a missing one hides its wait reasons. */
const sourcesSchema = z.object({
  indexedAt: z.number().nullable(),
  threads: z.number(),
  pendingThreads: z.number(),
  unavailable: z.array(z.string()),
});
export type SourceHealth = z.infer<typeof sourcesSchema>;

const blockSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  column: columnSchema,
  kind: z.enum(["turn", "verification"]),
  start: z.number(),
  end: z.number().nullable(),
  tone: z.enum(["done", "failed", "interrupted", "running"]),
  title: z.string(),
  detail: z.string(),
  leaseWaitMs: z.number().nullable(),
});
const gapSchema = z.object({
  start: z.number(),
  end: z.number(),
  open: z.boolean(),
  reason: z.enum(WAIT_REASONS).nullable(),
  detail: z.string().nullable(),
});
const agentSchema = z.object({
  threadId: z.string(),
  parentId: z.string().nullable(),
  depth: z.number(),
  title: z.string(),
  column: columnSchema,
  providerId: z.string(),
  model: z.string().nullable(),
  reasoning: z.string().nullable(),
  /** The permission mode of the agent's latest request, from the index; null when not known. */
  permission: z.string().nullable(),
  status: z.string(),
  turns: z.number(),
  workedMs: z.number(),
  startedAt: z.number(),
  lastActiveAt: z.number(),
  waiting: z.string().nullable(),
});
export type AgentRow = z.infer<typeof agentSchema>;

const receiptSchema = z.object({
  sessionId: z.string(),
  headSha: z.string(),
  sessionStatus: z.string(),
  superseded: z.boolean(),
  startedAt: z.number(),
  passed: z.number(),
  failed: z.number(),
  running: z.number(),
  other: z.number(),
  requirements: z.array(z.string()),
  hostLabel: z.string().nullable(),
  matchedBy: z.enum(["worktree", "head"]),
});
const screenshotSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  url: z.string(),
  taskKey: z.string(),
  createdAt: z.number(),
});

const rowTextSchema = { preview: z.string(), text: z.string().nullable(), cut: z.boolean() };
const conversationRowSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("message"),
    seq: z.number(),
    at: z.number(),
    from: z.object({ kind: z.enum(["peter", "bb", "automation", "thread"]), label: z.string(), threadId: z.string().nullable() }),
    ...rowTextSchema,
  }),
  z.object({ kind: z.literal("reply"), seq: z.number(), at: z.number(), ...rowTextSchema }),
  z.object({ kind: z.literal("reply-pending"), seq: z.number(), at: z.number() }),
  z.object({ kind: z.literal("ended"), seq: z.number(), at: z.number(), outcome: z.enum(["failed", "interrupted"]), error: z.string().nullable() }),
  z.object({ kind: z.literal("working"), seq: z.number(), at: z.number() }),
]);
/** One page of the selected agent's conversation, from the index (see src/messages.ts). */
export const conversationSchema = z.object({
  threadId: z.string(),
  rows: z.array(conversationRowSchema),
  earlier: z.number().nullable(),
  latest: z.boolean(),
});

export const runDetailSchema = z.object({
  summary: runSummarySchema,
  now: z.number(),
  agents: z.array(agentSchema),
  blocks: z.array(blockSchema),
  gaps: z.array(gapSchema),
  artifacts: z.object({
    prs: z.array(prRefSchema),
    receipts: z.array(receiptSchema),
    screenshots: z.array(screenshotSchema),
  }),
  metadata: z.array(z.object({ label: z.string(), value: z.string(), mono: z.boolean() })),
  unavailable: z.array(z.string()),
  /**
   * The span the page shows. A run page draws at most one day and a fixed
   * number of blocks at a time, whatever the size of the run; `earlier` pages
   * back. Agents with no turn in the span are left out of the list.
   */
  window: z.object({
    since: z.number(),
    until: z.number(),
    /** True for the latest span; false while paging back. */
    latest: z.boolean(),
    /** Pass as `until` to show the span before this one; null when nothing is earlier. */
    earlier: z.number().nullable(),
    /** Turns in this day left out to stay within the block cap; `earlier` shows them. */
    clipped: z.number(),
    /** Agents of the run with no turn in the span, not listed. */
    quietAgents: z.number(),
  }),
  /** The run's task decisions and screenshots are still being read; the page refetches when they land. */
  tasksPending: z.boolean(),
  /** The selected agent's conversation; null when that agent is not in this run. */
  conversation: conversationSchema.nullable(),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

const commandStateSchema = z.object({
  hostId: z.string(),
  hostLabel: z.string(),
  ranAt: z.number().nullable(),
  ok: z.boolean(),
  durationMs: z.number().nullable(),
  error: z.string().nullable(),
  /** The last good metrics document, as the command printed it; the page parses it with the contract. */
  output: z.string().nullable(),
});
export type CommandState = z.infer<typeof commandStateSchema>;

export const dashboardSchema = z.object({
  projects: z.array(z.object({ id: z.string(), name: z.string(), configured: z.boolean() })),
  projectId: z.string().nullable(),
  command: z.string().nullable(),
  hosts: z.array(commandStateSchema),
  refreshing: z.boolean(),
});
export type DashboardView = z.infer<typeof dashboardSchema>;

export const rpcContract = defineRpcContract({
  runs_list: {
    input: z.null(),
    output: z.object({ now: z.number(), runs: z.array(runSummarySchema), sources: sourcesSchema }),
  },
  run_detail: {
    input: z.object({
      rootId: z.string().regex(/^thr_[a-z0-9]+$/),
      /** The end of the span to show; omitted or null for the latest. */
      until: z.number().int().nonnegative().nullable().optional(),
      /** An agent to list even when it had no turn in the span. */
      threadId: z.string().regex(/^thr_[a-z0-9]+$/).nullable().optional(),
      /** The conversation page before this event sequence; omitted or null for the latest. */
      before: z.number().int().nonnegative().nullable().optional(),
    }),
    output: runDetailSchema.nullable(),
  },
  dashboard_get: {
    input: z.object({ projectId: z.string().nullable() }),
    output: dashboardSchema,
  },
  dashboard_refresh: {
    input: z.object({ projectId: z.string() }),
    output: dashboardSchema,
  },
});

/** Realtime channel: the index or a command result changed; pages refetch. */
export const CHANGED_CHANNEL = "factory-changed";
