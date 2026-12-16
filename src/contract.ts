// The RPC contract between server.ts and the pages. Every method reads; none
// writes to BB, GitHub or Tasks. `dashboard_refresh` and `engineering_refresh`
// run the project's configured metrics and engineering commands, set in the
// plugin settings.
import type { defineRpcContract as DefineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { COLUMNS, RUN_OUTCOMES, RUN_STATUSES, WAIT_REASONS } from "./model";
import { REPO_PATTERN } from "./github";
import { parseRangeKey, RANGE_KEY_PATTERN } from "./range";

// The app bundle cannot import the SDK root, and defineRpcContract is an
// identity function; keep its typing through a type-only import.
const defineRpcContract = ((contract: unknown) => contract) as typeof DefineRpcContract;

const columnSchema = z.enum(COLUMNS);
const starterSchema = z.object({
  kind: z.enum(["outside", "person", "automation", "desk", "thread", "unknown"]),
  label: z.string(),
});
export const prRefSchema = z.object({
  number: z.number(),
  url: z.string(),
  title: z.string(),
  state: z.enum(["draft", "open", "merged", "closed"]),
  inMergeQueue: z.boolean(),
  /**
   * When GitHub last updated the pull request, from BB's PR status; null when
   * it did not say. BB reports no merge or close time, and a merge or close
   * is never later than this.
   */
  updatedAt: z.number().nullable(),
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
  /**
   * The run's last sign of life: its newest turn start or end, request,
   * question or usage limit. A thread working now counts as now, unless the
   * service read its newest event and that is older.
   */
  lastEventAt: z.number(),
  starter: starterSchema,
  status: z.enum(RUN_STATUSES),
  /**
   * One line on why: "A question in Build the Factory plugin", "Now in Review";
   * for a failed run its last error, for a blocked one its latest `Blocked:` comment.
   */
  statusReason: z.string().nullable(),
  /** When the run entered its status, when known: the question, the failure, the `Blocked:` comment. */
  since: z.number().nullable(),
  /** The latest indexed failed turn on the root, including after a retry. */
  failedAt: z.number().nullable(),
  /**
   * When a finished run ended, when the index knows: its last turn's end for
   * an ending without a merge or close, the 7-day mark for an abandoned one,
   * and for a merge or close the time Factory's GitHub read gives (BB reports
   * none). Null while it runs, and for a merge or close GitHub has not given.
   */
  endedAt: z.number().nullable(),
  observedEnding: z.object({ kind: z.enum(["ended", "abandoned"]), at: z.number() }).nullish(),
  threadCount: z.number(),
  /** The column of the latest turn. */
  stage: columnSchema.nullable(),
  pr: prRefSchema.nullable(),
  terminalPrs: z.array(prRefSchema).optional(),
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
  /** The root thread's branch, when its environment has one. */
  branch: z.string().nullable(),
  /**
   * Whose Discord message started the run, from the Discord plugin's start
   * record (its `starts.authors`); null for a run it did not start.
   */
  /**
   * Who asked for the run in Discord, from the Discord plugin's
   * `starts.authors`. `name` is null when the Discord plugin started the run
   * but could not say who asked: unknown, never the ordinary starter.
   */
  requestedBy: z
    .object({
      name: z.string().nullable(),
      githubLogin: z.string().nullable(),
      /** Their Discord user id, as `starts.authors` gave it; null or absent when not known. */
      discordId: z.string().nullable().optional(),
      via: z.literal("discord"),
    })
    .nullable(),
  /**
   * For a standing coordinator: its own thread is not archived and is working,
   * waiting on a question, or moved in the last hour. Runs lists only a live
   * one. Null for any other run.
   */
  live: z.boolean().nullable().optional(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

// The facts behind the Runs page's three check-ins (src/checkins.ts): open
// decisions, in-progress tasks with their threads, and task status changes.
export const decisionSchema = z.object({
  key: z.string(),
  title: z.string(),
  /** The task's `decision` and `approval` labels. */
  labels: z.array(z.string()),
  /** The task's due date, YYYY-MM-DD; null when it has none. */
  dueDate: z.string().nullable(),
  createdAt: z.number(),
  /** The run that asked: its `Asker:` thread's run, else the run of its parent task or of its own key. */
  runRootId: z.string().nullable(),
});
export type Decision = z.infer<typeof decisionSchema>;

export const watchedTaskSchema = z.object({
  key: z.string(),
  title: z.string(),
  /** Latest observed task update or comment. */
  updatedAt: z.number(),
  /** The threads attached to the task in BB Tasks. */
  threads: z.array(
    z.object({
      threadId: z.string(),
      title: z.string(),
      /** Working now, or waiting on a question. */
      live: z.boolean(),
      archived: z.boolean(),
      deleted: z.boolean().optional(),
      /** Its last sign of life, as for a run's `lastEventAt`. */
      movedAt: z.number(),
    }),
  ),
  /** A healthy enabled automation that wakes an attached thread, when known. */
  gate: z.string().nullable(),
  runRootId: z.string().nullable(),
});
export type WatchedTask = z.infer<typeof watchedTaskSchema>;

export const statusMoveSchema = z.object({
  key: z.string(),
  title: z.string(),
  /** The latest status change: the status it moved to, as BB Tasks wrote it ("In review"), and when. */
  to: z.string(),
  /** Who moved it, or null when a dispatch moved it. */
  by: z.string().nullable(),
  /** The preset a dispatch handed the task to, when a dispatch moved it. */
  dispatchedTo: z.string().nullable(),
  at: z.number(),
  /** How many status changes the task had in the last 24 hours. */
  changes: z.number(),
  changeTimes: z.array(z.number()).optional(),
  runRootId: z.string().nullable(),
});
export type StatusMove = z.infer<typeof statusMoveSchema>;

export const checkInsSchema = z.object({
  /** Open tasks labelled `decision` or `approval`. */
  decisions: z.array(decisionSchema),
  /** `in_progress` tasks whose attached threads the service has read. */
  inProgress: z.array(watchedTaskSchema),
  /** Tasks whose status changed in the last 24 hours, among the tasks the service reads. */
  statusMoves: z.array(statusMoveSchema),
  /** False when automations were not read: then no task can show a wake gate. */
  gatesKnown: z.boolean(),
  /** When the oldest automations list behind the gates was read; null when none was needed. */
  gatesCheckedAt: z.number().nullable(),
});
export type CheckIns = z.infer<typeof checkInsSchema>;
export const NO_CHECK_INS: CheckIns = { decisions: [], inProgress: [], statusMoves: [], gatesKnown: false, gatesCheckedAt: null };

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
    from: z.object({ kind: z.enum(["you", "bb", "automation", "thread"]), label: z.string(), threadId: z.string().nullable() }),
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
  /**
   * The last good document: the metrics JSON as the command printed it, or
   * the factory score report as its parser left it. The page parses it with
   * the contract.
   */
  output: z.string().nullable(),
});
export type CommandState = z.infer<typeof commandStateSchema>;

/** A project command's last result on each machine that holds the project, for the page that renders it. */
const commandViewSchema = z.object({
  /** `configured`: the project has this page's command set. */
  projects: z.array(z.object({ id: z.string(), name: z.string(), configured: z.boolean() })),
  projectId: z.string().nullable(),
  command: z.string().nullable(),
  hosts: z.array(commandStateSchema),
  refreshing: z.boolean(),
  /** The date range the hosts' results are for (the Dashboard's metrics); null for a command that takes none. */
  range: z.string().nullable(),
  /** Whether the command takes a range through {since} and {until}; when not, `hosts` hold its own default window. */
  rangeApplies: z.boolean(),
});
export type CommandView = z.infer<typeof commandViewSchema>;

/** A date range key the picker can make: "7d", or "2026-12-01..2026-12-07". */
const rangeKeySchema = z.string().regex(RANGE_KEY_PATTERN).refine((key) => parseRangeKey(key) !== null, "Not a range the picker offers.");

/** The dashboard: the metrics command. */
export const dashboardSchema = commandViewSchema;
export type DashboardView = CommandView;
/** Engineering (FV-11): the engineering command, `factory:score -- --json`. */
export const engineeringSchema = commandViewSchema;
export type EngineeringView = CommandView;

// ---------- Contributors (NM-3477) ----------

/** A source the Contributors view reads: answering, not answering, or not set up. Never read as empty. */
const contributorSourceSchema = z.object({
  /** `partial`: part of the read answered, and `reason` says which part did not. */
  state: z.enum(["ok", "partial", "unavailable", "off"]),
  /** When the last good read landed; null when none has. */
  readAt: z.number().nullable(),
  reason: z.string().nullable(),
});
export type ContributorSource = z.infer<typeof contributorSourceSchema>;

/** The run on this BB a request or pull request belongs to. */
const linkedRunSchema = z.object({ rootId: z.string(), title: z.string(), status: z.enum(RUN_STATUSES) }).nullable();

export const githubPrSchema = z.object({
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["draft", "open", "merged", "closed"]),
  review: z.enum(["approved", "changes_requested", "review_required", "none"]),
  /** The head commit's combined checks. */
  checks: z.enum(["passing", "failing", "pending", "none"]),
  /** The head commit's full SHA; null when GitHub gave none that reads as one. */
  headSha: z.string().nullable(),
  /** GitHub login, lowercased. */
  author: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** When it merged or closed; null while open. */
  endedAt: z.number().nullable(),
  /** Updated inside the window. An open one from before it still counts as open. */
  inWindow: z.boolean(),
  run: linkedRunSchema,
  /**
   * The run summary behind the pull request: `run` when a run on this BB made
   * it, `missing` when none reached Factory (the author's BB publishes none yet).
   */
  summary: z.enum(["run", "missing"]),
});
export type GithubPr = z.infer<typeof githubPrSchema>;

export const githubIssueSchema = z.object({
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["open", "closed"]),
  author: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Updated inside the window. An open one from before it still counts as open. */
  inWindow: z.boolean(),
});
export type GithubIssue = z.infer<typeof githubIssueSchema>;

/** One of Claudia's reply threads, from the Discord plugin's `contributors.threads`. */
export const contributorThreadSchema = z.object({
  threadId: z.string(),
  /** The Discord thread's link; null when its server is unknown. */
  url: z.string().nullable(),
  request: z.string(),
  state: z.enum(["started", "asked", "replied", "refused", "failed", "open"]),
  openQuestion: z.string().nullable(),
  taskKey: z.string().nullable(),
  createdAt: z.number(),
  run: linkedRunSchema,
});
export type ContributorThread = z.infer<typeof contributorThreadSchema>;

export const contributorSchema = z.object({
  /** The GitHub login, or `discord:<id>` for a Discord author with no GitHub login. */
  id: z.string(),
  name: z.string(),
  githubLogin: z.string().nullable(),
  /** Their Discord identity: linked through the Discord plugin's People record, or unlinked; null when none is mapped. */
  discord: z.object({ authorId: z.string(), linked: z.boolean() }).nullable(),
  threads: z.array(contributorThreadSchema),
  prs: z.array(githubPrSchema),
  issues: z.array(githubIssueSchema),
  /** Open and draft pull requests; null when GitHub did not answer or the person has no login. */
  openPrs: z.number().nullable(),
  /** More open pull requests than the configured limit. */
  overLimit: z.boolean(),
  /** Pull requests ready for the owner's review. */
  needsYou: z.number(),
  lastActiveAt: z.number().nullable(),
});
export type Contributor = z.infer<typeof contributorSchema>;

export const contributorsViewSchema = z.object({
  now: z.number(),
  people: z.array(contributorSchema),
  github: contributorSourceSchema.extend({
    repos: z.array(z.string()),
    windowDays: z.number(),
    /** Repositories whose search hit GitHub's 100-result page. */
    truncated: z.array(z.string()),
  }),
  discord: contributorSourceSchema,
  openPrLimit: z.number(),
  /** Whose work is left out as yours: the owner setting, else the login gh is signed in as. */
  owner: z.object({ logins: z.array(z.string()), from: z.enum(["setting", "gh", "unknown"]) }),
  /** When the background service last finished reading both sources; null before its first round. */
  readAt: z.number().nullable(),
});
export type ContributorsView = z.infer<typeof contributorsViewSchema>;

// ---------- a contributor's pull request in detail (NM-3732) ----------

/** One hosted check on the head commit: a check run or a commit status. */
export const prCheckSchema = z.object({
  name: z.string(),
  kind: z.enum(["check_run", "status"]),
  outcome: z.enum(["failing", "pending", "passing", "neutral", "skipped"]),
  /** GitHub's own word for it, lowercased and spaced: "success", "in progress", "timed out". */
  state: z.string(),
  /** Its details page: an https URL, or null when GitHub gave none that is safe. */
  url: z.string().nullable(),
  at: z.number().nullable(),
});
export type PrCheck = z.infer<typeof prCheckSchema>;

/** A published verification receipt comment, as read: hex digests and a status word, never the comment's text. */
export const prReceiptReadSchema = z.object({
  /** The comment's link on github.com; null when it is not one. */
  url: z.string().nullable(),
  /** Who posted it: their GitHub login, lowercased. */
  author: z.string(),
  authorIsBot: z.boolean(),
  /** When the comment was last edited (a republished receipt edits its comment). */
  at: z.number(),
  /** False when the comment carries the receipt marker but not a well-formed status, head and digest. */
  readable: z.boolean(),
  status: z.string().nullable(),
  headSha: z.string().nullable(),
  receiptSha256: z.string().nullable(),
  publicReceiptSha256: z.string().nullable(),
});
export type PrReceiptRead = z.infer<typeof prReceiptReadSchema>;

export const prReceiptSchema = prReceiptReadSchema.extend({
  /**
   * Who posted it, as Factory can tell: the pull request's author (their own
   * receipt, information only), one of your GitHub logins (your
   * qualification), or someone else.
   */
  source: z.enum(["contributor", "owner", "other"]),
  /** For the pull request's current head, an older one, or unknown when unreadable or the head is unknown. */
  head: z.enum(["current", "stale", "unknown"]),
});
export type PrReceipt = z.infer<typeof prReceiptSchema>;

/** An image attached in the description or a comment, on GitHub's attachment hosts only. */
export const prScreenshotSchema = z.object({
  url: z.string(),
  /** Its alt text: clipped and redacted; empty when it had none. */
  alt: z.string(),
  from: z.enum(["description", "comment"]),
  /** Who posted the comment; null for the description. */
  author: z.string().nullable(),
  /** The comment's link; null for the description. */
  sourceUrl: z.string().nullable(),
  at: z.number().nullable(),
});
export type PrScreenshot = z.infer<typeof prScreenshotSchema>;

const prDetailReadShape = {
  /** The head commit the checks are for. */
  headSha: z.string().nullable(),
  checks: z.array(prCheckSchema),
  /** How many checks GitHub has for the head; more than `checks` when it had more than Factory reads. */
  checksTotal: z.number(),
  screenshots: z.array(prScreenshotSchema),
  /** The latest comments read, of all the pull request has. */
  commentsRead: z.number(),
  commentsTotal: z.number(),
};
export const prDetailReadSchema = z.object({ ...prDetailReadShape, receipts: z.array(prReceiptReadSchema) });
export type PrDetailRead = z.infer<typeof prDetailReadSchema>;

export const prDetailSchema = z.object({ ...prDetailReadShape, receipts: z.array(prReceiptSchema), readAt: z.number() });
export type PrDetail = z.infer<typeof prDetailSchema>;

export const contributorPrViewSchema = z.object({
  now: z.number(),
  github: contributorSourceSchema,
  person: z.object({ id: z.string(), name: z.string(), githubLogin: z.string().nullable() }).nullable(),
  /** Null when the person has no such pull request on Contributors now. */
  pr: githubPrSchema.nullable(),
  /** What the background pass last read about it; null when it read nothing. */
  detail: prDetailSchema.nullable(),
  /** Why there is no detail, or why it may be behind; null when it is current. */
  detailNote: z.string().nullable(),
  owner: z.object({ logins: z.array(z.string()), from: z.enum(["setting", "gh", "unknown"]) }),
});
export type ContributorPrView = z.infer<typeof contributorPrViewSchema>;

// ---------- per-person workload (FV-67, NM-3935) ----------

/** One person as the caller names them: the Discord plugin's People record, or its owner. Id is their Discord user id. */
export const workloadPersonInSchema = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  name: z.string().max(100),
  githubLogin: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/).nullable(),
  owner: z.boolean(),
});
export type WorkloadPersonIn = z.infer<typeof workloadPersonInSchema>;

const workloadRunSchema = z.object({ rootId: z.string(), title: z.string(), status: z.enum(RUN_STATUSES), lastMovedAt: z.number() });
const workloadPrSchema = z.object({ url: z.string(), repo: z.string(), number: z.number(), title: z.string(), state: z.enum(["draft", "open"]), lastMovedAt: z.number() });
export type WorkloadPr = z.infer<typeof workloadPrSchema>;

export const workloadPersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  githubLogin: z.string().nullable(),
  owner: z.boolean(),
  runs: z.object({
    /**
     * `all`: the owner, whose runs are all on this BB. `here`: a collaborator's
     * runs Discord intake started here; their own BB's are not counted.
     * `not-visible`: a collaborator with no run here, so their work is not
     * visible on this BB, which is not the same as idle. `unknown`: the run
     * list, or who asked for its runs, could not be read.
     */
    seen: z.enum(["all", "here", "not-visible", "unknown"]),
    /** Running, waiting on you or blocked; null unless `seen` is `all` or `here`. */
    open: z.number().nullable(),
    /** Waiting on you: what the Runs page's Needs you filter shows. */
    waiting: z.number().nullable(),
    /** The open runs, latest move first. */
    items: z.array(workloadRunSchema),
  }),
  prs: z.object({
    /** Null when GitHub was not read or the person has no GitHub login; `why` says which. */
    draft: z.number().nullable(),
    ready: z.number().nullable(),
    why: z.enum(["no-login", "unavailable"]).nullable(),
    /** The open pull requests, drafts included, latest move first. */
    items: z.array(workloadPrSchema),
  }),
  /** When the latest of their open runs and pull requests moved; null when none is open or known. */
  lastMovedAt: z.number().nullable(),
});
export type WorkloadPerson = z.infer<typeof workloadPersonSchema>;

export const workloadViewSchema = z.object({
  now: z.number(),
  people: z.array(workloadPersonSchema),
  /** Sources not read, named as `runs_list` names them plus the run index, Discord's requesters and GitHub. A count they feed is null. */
  unavailable: z.array(z.string()),
});
export type WorkloadView = z.infer<typeof workloadViewSchema>;

export const rpcContract = defineRpcContract({
  runs_list: {
    input: z.null(),
    output: z.object({ now: z.number(), runs: z.array(runSummarySchema), sources: sourcesSchema, checkIns: checkInsSchema }),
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
  contributors_list: {
    input: z.null(),
    output: contributorsViewSchema,
  },
  /** One contributor's pull request, from what the background GitHub read stored. */
  contributor_pr: {
    input: z.object({
      personId: z.string().min(1).max(200),
      repo: z.string().regex(REPO_PATTERN),
      number: z.number().int().positive().max(999_999_999),
    }),
    output: contributorPrViewSchema,
  },
  /** Per-person workload for the people named (the Discord plugin's People records); reads only what the service stored. */
  workload_get: {
    input: z.object({ people: z.array(workloadPersonInSchema).max(200) }),
    output: workloadViewSchema,
  },
  /** The metrics result for a date range (default the last 7 days); a range with no result yet starts its run. */
  dashboard_get: {
    input: z.object({ projectId: z.string().nullable(), range: rangeKeySchema.optional() }),
    output: dashboardSchema,
  },
  dashboard_refresh: {
    input: z.object({ projectId: z.string(), range: rangeKeySchema.optional() }),
    output: dashboardSchema,
  },
  engineering_get: {
    input: z.object({ projectId: z.string().nullable() }),
    output: engineeringSchema,
  },
  /** Starts the engineering command and returns at once; it spawns, posts and merges nothing. */
  engineering_refresh: {
    input: z.object({ projectId: z.string() }),
    output: engineeringSchema,
  },
});

/** Realtime channel: the index or a command result changed; pages refetch. */
export const CHANGED_CHANNEL = "factory-changed";
