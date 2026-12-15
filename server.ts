// Factory views: a read-only index of BB runs, for the Runs list, the run page,
// Contributors, the dashboard and Engineering.
//
// One background service does all the work. Its pass lists threads, appends
// each thread's new events past its sequence cursor, gathers the facts that
// explain waits (desks, Trail gates, decision tasks, pull requests) and the
// facts behind the Runs page's check-ins (decisions and approvals, in-progress
// tasks with their threads, status changes, wake gates), and rebuilds the
// index from the store. RPC handlers only read what it built, so
// they answer in milliseconds whatever the size of a run. Per-project
// commands, set in the plugin settings, supply verification rows, the
// metrics document and the factory score report (Engineering). Contributors
// comes from two more background reads: the Discord plugin's reply threads
// and run requesters (the FV-23 shared contract), and GitHub's pull
// requests and issues through the host's `gh` (src/github.ts), with the
// head checks, receipts and screenshots of the open pull requests
// contributors made without a run here (src/pr-detail.ts). The plugin
// spawns no thread, sends no message, posts no review and merges nothing:
// every SDK and RPC call here reads.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { CHANGED_CHANNEL, NO_CHECK_INS, rpcContract, type CheckIns, type CommandState, type CommandView, type PrRef, type RunDetail, type RunSummary } from "./src/contract";
import { askerIn, buildCheckIns, statusChangeIn, type AttachmentState, type TaskFacts } from "./src/checkin-facts";
import { DAY_MS as CHECK_IN_DAY_MS, isStalledTask } from "./src/checkins";
import { INDEXED_EVENT_TYPES, REPLY_SCAN, closingReply, deriveActivity, slimEvent, type RawEvent } from "./src/events";
import { EVENT_WINDOW, conversationPage, type Conversation, type MissingReply } from "./src/messages";
import { hostContract } from "./src/host-contract";
import { METRICS_COMMAND_EXAMPLE, parseMetrics } from "./src/metrics";
import { ENGINEERING_COMMAND_EXAMPLE, parseEngineering } from "./src/engineering";
import type { ThreadActivity, ThreadFacts } from "./src/model";
import { isWorking, taskKeyIn, type Desk } from "./src/runs";
import { latestBlockedNote, type BlockedNote } from "./src/blocked";
import { DEFAULT_RANGE_KEY, fillRange, parseRangeKey, rangeBounds, takesRange } from "./src/range";
import { scorersFromRuns, type ScoredRun } from "./src/scorers";
import { STORE_MIGRATIONS, createStore, type CommandKind } from "./src/store";
import { parseVerificationRows } from "./src/verification";
import { DISCORD_PLUGIN_ID, buildIndex, lastIndexedAt, listRuns, pageScope, prRuns, runDetail, type Index, type OpenDecision, type TrailFacts } from "./src/view";
import { buildWorkload } from "./src/workload";
import { buildContributors, discordFallbackName, type DiscordFacts, type DiscordThreadIn, type GithubFacts } from "./src/contributors";
import { GITHUB_FAILURES, classifyGhFailure, parseGithubDetail, parseGithubLogins, parseGithubRepos, parseGithubSearch, reposFromUrls, windowStart, type GithubFailure } from "./src/github";
import { DETAIL_PRS_MAX, buildContributorPr, detailCandidates, type PrDetailEntry } from "./src/pr-detail";
import { COMMAND_TIMEOUT_MAX_MS, GITHUB_TIMEOUT_MS } from "./src/host-contract";
import type { DecisionTask, TrailStep } from "./src/waits";

export { rpcContract };

const projectCommandsSchema = z.array(
  z
    .object({
      project: z.string().regex(/^proj_[a-z0-9]+$/, "project must be a BB project id (proj_...)"),
      metrics: z.string().max(4000).optional(),
      verification: z.string().max(4000).optional(),
      engineering: z.string().max(4000).optional(),
    })
    .strict(),
);
type ProjectCommands = z.infer<typeof projectCommandsSchema>;
/** The commands whose output a page renders: the dashboard's and Engineering's. */
type ReportKind = Exclude<CommandKind, "verification">;

/**
 * Each report command's output, checked against its contract. The metrics
 * document is kept as printed; the factory score report is kept as its
 * parser left it, with credentials cut out and long text bounded, since its
 * evidence quotes review findings and test names.
 */
const REPORTS: Record<ReportKind, (stdout: string) => { ok: true; output: string } | { ok: false; error: string }> = {
  metrics: (stdout) => {
    const parsed = parseMetrics(stdout);
    return parsed.ok ? { ok: true, output: stdout } : parsed;
  },
  engineering: (stdout) => {
    const parsed = parseEngineering(stdout);
    return parsed.ok ? { ok: true, output: JSON.stringify(parsed.report) } : parsed;
  },
};

const EVENT_PAGE = 100;
/** At most this many archived-thread pages per pass, so a huge archive cannot stretch a pass. */
const ARCHIVED_PAGES = 5;
/** Threads touched this recently get their Trail, labels and pull requests refreshed each pass. */
const HOT_MS = 3 * 24 * 60 * 60_000;
const LABEL_TTL_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 5 * 60_000;
/** factory:score runs metrics:factory and verify:failures before it scores, so it gets the longest run the host allows. */
const COMMAND_TIMEOUTS: Record<CommandKind, number> = { metrics: COMMAND_TIMEOUT_MS, verification: COMMAND_TIMEOUT_MS, engineering: COMMAND_TIMEOUT_MAX_MS };
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const RASTER = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** Pages refetch on the change signal at most this often. */
const PUBLISH_GAP_MS = 2_000;
/** Threads derived per step of a rebuild; handlers answer between steps. */
const REBUILD_CHUNK = 20;
/** While a thread works, the index is rebuilt this often so open turns' clocks move. */
const TICK_MS = 15_000;
/**
 * A Trail batch may fail this many times while it is halved to find the
 * threads it fails on; more means the Trail plugin itself is down. The
 * budget matches the old cost of reading a 20-thread batch one at a time.
 */
const TRAIL_FAILURES = 20;
/** A thread whose Trail view fails on its own is skipped this long. */
const TRAIL_BROKEN_MS = 30 * 60_000;
const TASK_TTL_MS = 60_000;
/** A run page's extras (older Trail views, decisions, screenshots) are reread after this long. */
const PAGE_EXTRAS_TTL_MS = 2 * 60_000;
/** How often an open pull request's branch commits are read again. */
const COMMITS_TTL_MS = 10 * 60_000;
const PAGE_EXTRAS_MAX = 40;
const PAGE_QUEUE_MAX = 8;
const PAGE_IDLE_MS = 60_000;
/** A run page reads Trail views for at most this many of its threads, and decisions and screenshots for this many task keys. */
const PAGE_TRAIL_THREADS = 40;
const PAGE_TASK_KEYS = 6;
const PAGE_MAX_SCREENSHOTS = 24;
/** Closing replies read per pass for recent turns; a page's own are read when it asks. */
const REPLIES_PER_PASS = 60;
/** Threads whose page asked for closing replies, waiting for the service. */
const REPLY_QUEUE_MAX = 8;
/** Handlers this slow are logged. */
const SLOW_HANDLER_MS = 250;
/** In-progress tasks whose attached threads are read per pass; each list is kept LABEL_TTL_MS. */
const TASK_THREAD_READS = 40;
/** Comment histories shared by status changes, quiet tasks and blocked reasons in one pass. */
const COMMENT_READS = 30;
/**
 * A project's automations are read again after this long, and only while a
 * task is this close to stalling. The list holds every automation the project
 * ever had (about 20 MB in a busy project), so the cache outlives changes in
 * which tasks need it; Stalled shows how old it is.
 */
const GATES_TTL_MS = 30 * 60_000;
/** Working threads whose newest event is read per pass, when nothing the index holds is newer than about a day. */
const LATEST_EVENT_READS = 20;
const LATEST_EVENT_TTL_MS = 10 * 60_000;
/** GitHub is read again after this long, or at once when its repositories or window change. */
const GITHUB_TTL_MS = 10 * 60_000;
/** The most run roots one `starts.authors` call names (the shared contract's cap). */
const REQUESTER_IDS_MAX = 500;
const DISCORD_PLUGIN = DISCORD_PLUGIN_ID;
/** Contributors' reads run on their own loop: after each index pass, and at least this often. */
const CONTRIBUTORS_IDLE_MS = 60_000;
/** How long one round of Discord reads may take before it counts as no answer. */
const DISCORD_DEADLINE_MS = 30_000;
/** How long one GitHub read of every repository may take before it counts as timed out. */
const GITHUB_DEADLINE_MS = 3 * 60_000;
const NOT_READ_YET = "Not read yet";
/** What Contributors says when the Discord plugin threw: its error text goes to the log only. */
const DISCORD_NO_ANSWER = "The Discord plugin did not answer";
type Screenshot = RunDetail["artifacts"]["screenshots"][number];

/**
 * How hard the indexer may lean on the BB server. Event reads are serial and
 * paced; one pass reads at most `eventPagesPerPass` pages, newest threads
 * first, and saves its place after every page. The first backfill of a few
 * hundred threads therefore spreads over several passes at a few requests a
 * second, and BB's own requests never queue behind it.
 */
export type Tuning = {
  eventPagesPerPass: number;
  requestGapMs: number;
  minPassGapMs: number;
  passIntervalMs: number;
};
export const DEFAULT_TUNING: Tuning = { eventPagesPerPass: 120, requestGapMs: 250, minPassGapMs: 20_000, passIntervalMs: 60_000 };

/**
 * Spaces calls at least `gapMs` apart, across every caller that shares it.
 * A wait ends at once, rejecting with the signal's reason, when the signal
 * aborts, so a stopping service never sits out its queue.
 */
export function createPacer(gapMs: number): (signal: AbortSignal) => Promise<void> {
  let next = 0;
  return async (signal) => {
    signal.throwIfAborted();
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gapMs;
    if (at > now) await abortableSleep(at - now, signal);
  };
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// ---------- wire shapes of the plugins this one reads ----------

const botsSchema = z.object({
  bots: z.array(z.object({ name: z.string(), mainThreadId: z.string().nullish().catch(null) })),
});
const trailStepSchema = z.object({
  title: z.string(),
  gate: z.boolean().catch(false),
  status: z.string().catch(""),
  startedAt: z.number().nullable().catch(null),
  endedAt: z.number().nullable().catch(null),
  request: z.object({ summary: z.string() }).nullable().catch(null),
});
const trailViewSchema = z.record(
  z.string(),
  z.object({ needsYou: z.boolean().catch(false), steps: z.array(trailStepSchema).catch([]) }).passthrough().nullable(),
);
const prSchema = z.object({
  number: z.number(),
  title: z.string().catch(""),
  url: z.string(),
  state: z.enum(["draft", "open", "merged", "closed"]),
  inMergeQueue: z.boolean().nullish().catch(false),
  updatedAt: z.string().nullish().catch(null),
  checks: z
    .object({
      state: z.enum(["passing", "failing", "pending", "no_checks", "unknown"]).catch("unknown"),
      totalCount: z.number(),
      passedCount: z.number(),
      failedCount: z.number(),
      pendingCount: z.number(),
    })
    .nullish()
    .catch(null),
});
const prResultSchema = z.record(
  z.string(),
  z.union([z.object({ outcome: z.literal("available"), pullRequest: prSchema }), z.object({ outcome: z.string() })]),
);
// BB's git status for an environment: its head and the commits its branch holds past the merge base.
const SHA = /^[0-9a-f]{7,40}$/;
const gitStatusSchema = z.record(
  z.string(),
  z
    .object({
      outcome: z.string(),
      workspace: z
        .object({
          checkout: z.object({ headSha: z.string().nullish().catch(null) }).passthrough().nullish().catch(null),
          mergeBase: z.object({ commits: z.array(z.object({ sha: z.string() }).passthrough()).catch([]) }).passthrough().nullish().catch(null),
        })
        .passthrough()
        .nullish()
        .catch(null),
    })
    .passthrough(),
);
const tasksProjectSchema = z.object({ id: z.string(), prefix: z.string(), linkedBbProjectId: z.string().nullish().catch(null) });
const taskSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.string(),
  parentTaskId: z.string().nullable().catch(null),
  createdAt: z.string(),
  updatedAt: z.string(),
  labelIds: z.array(z.string()).catch([]),
  dueDate: z.string().nullable().catch(null),
  description: z.string().catch(""),
});
type Task = z.infer<typeof taskSchema>;
const attachmentSchema = z.object({ id: z.string(), fileName: z.string(), mime: z.string(), isImage: z.boolean(), createdAt: z.string() });
const commentSchema = z.object({ kind: z.string().catch(""), body: z.string().catch(""), createdAt: z.string().catch("") });
const taskThreadSchema = z.object({ threadId: z.string(), title: z.string().catch(""), liveStatus: z.string().catch(""), updatedAt: z.string().catch("") });
type TaskThread = z.infer<typeof taskThreadSchema>;
// An automation as the list returns it, cut to what names a task. Everything
// else, its environment included, is dropped here.
const automationsSchema = z.array(
  z.object({
    name: z.string().catch(""),
    enabled: z.boolean().catch(false),
    problem: z.unknown().optional(),
    execution: z.object({ mode: z.enum(["script", "agent"]), targetThreadId: z.string().nullish().catch(null) }).nullish().catch(null),
  }),
);
type Gate = NonNullable<TaskFacts["gates"]>[number];
const OPEN_STATUSES = ["backlog", "todo", "in_progress", "in_review"];
// The Discord plugin's reads for Contributors (the FV-23 shared contract,
// amendment 1). Either answers { available: false, reason } when its bot is
// off or its store cannot be read; that is unavailable, never empty.
const discordUnavailableSchema = z.object({ available: z.literal(false), reason: z.string().catch("The Discord plugin is unavailable") });
const discordThreadSchema = z.object({
  threadId: z.string(),
  guildId: z.string().nullable(),
  channelId: z.string(),
  authorId: z.string(),
  authorName: z.string().nullable(),
  githubLogin: z.string().nullable(),
  request: z.string(),
  state: z.enum(["started", "asked", "replied", "refused", "failed", "open"]).catch("open"),
  openQuestion: z.string().nullable(),
  runThreadId: z.string().nullable(),
  taskKey: z.string().nullable(),
  createdAt: z.number(),
});
const contributorThreadsSchema = z.union([discordUnavailableSchema, z.object({ available: z.literal(true), threads: z.array(z.unknown()) })]);
const startAuthorsSchema = z.union([
  discordUnavailableSchema,
  z.record(z.string(), z.object({ authorId: z.string(), authorName: z.string().nullable(), githubLogin: z.string().nullable() })),
]);

export default createFactoryPlugin();

export function createFactoryPlugin(overrides: Partial<Tuning> = {}) {
  const tuning: Tuning = { ...DEFAULT_TUNING, ...overrides };
  return (bb: BbPluginApi) => plugin(bb, tuning);
}

async function plugin(bb: BbPluginApi, tuning: Tuning) {
  const settings = bb.settings.define({
    windowDays: {
      type: "number",
      label: "Days of runs to index",
      description: "Runs whose threads changed within this many days appear on the Runs page.",
      experimental_schema: z.number().int().min(1).max(60),
      default: 14,
    },
    projectCommands: {
      type: "string",
      label: "Project commands",
      description:
        `A JSON list, one entry per BB project: {"project": "proj_…", "metrics": "<command>", "verification": "<command>", "engineering": "<command>"}. Each command runs in the project checkout on every machine that holds one. "metrics" prints the dashboard's metrics document (contract version 1) and runs hourly and on Refresh. "verification" prints one JSON line per verification command and runs every 15 minutes. "engineering" prints the Engineering tab's factory score report (contract version 1), such as ${ENGINEERING_COMMAND_EXAMPLE}, and runs hourly at half past and on Refresh. Each is optional. They run outside any sandbox with your permissions, so set only commands that read.`,
      experimental_multiline: true,
      experimental_schema: z.string().refine((value) => {
        try {
          return projectCommandsSchema.safeParse(JSON.parse(value)).success;
        } catch {
          return false;
        }
      }, `Use a JSON list such as [{"project": "proj_abc", "metrics": "${METRICS_COMMAND_EXAMPLE}"}]`),
      default: "[]",
    },
    githubRepos: {
      type: "string",
      label: "GitHub repositories for Contributors",
      description:
        "owner/name pairs, separated by commas or lines, whose pull requests and issues Contributors lists. Empty reads the repositories your runs' pull requests live in. Read in the background with gh on your first connected machine, never written to.",
      experimental_schema: z.string().max(2000).refine((value) => parseGithubRepos(value).ok, "Use owner/name pairs such as acme/web, acme/tools"),
      default: "",
    },
    ownerGithubLogins: {
      type: "string",
      label: "Your GitHub logins",
      description:
        "The GitHub logins whose work is yours, separated by commas: Contributors leaves them out. Empty uses the account gh is signed in as on the machine that reads GitHub; set this when that machine's gh is signed in as someone else, such as a service account.",
      experimental_schema: z.string().max(500).refine((value) => parseGithubLogins(value).ok, "Use GitHub logins such as peter-kim, peterkim2"),
      default: "",
    },
    githubWindowDays: {
      type: "number",
      label: "Days of GitHub activity",
      description: "Contributors lists pull requests, issues and Discord requests from this many days.",
      experimental_schema: z.number().int().min(1).max(90),
      default: 30,
    },
    openPrLimit: {
      type: "number",
      label: "Open pull requests per person",
      description: "Contributors flags a person with more open pull requests than this. It only shows the count; nothing is blocked.",
      experimental_schema: z.number().int().min(1).max(100),
      default: 5,
    },
  });
  async function projectCommands(): Promise<ProjectCommands> {
    try {
      return projectCommandsSchema.parse(JSON.parse((await settings.get()).projectCommands));
    } catch {
      return [];
    }
  }

  const db = bb.storage.database();
  bb.storage.migrate(db, STORE_MIGRATIONS);
  const store = createStore(db);
  const host = bb.hosts.experimental_client({ contract: hostContract });

  // ---------- what the background service has learned ----------

  const facts = {
    desks: new Map<string, Desk>(),
    trail: new Map<string, TrailFacts>(),
    /** Trail views read for an open run page's older threads; kept a few minutes. */
    pageTrail: new Map<string, { at: number; trail: TrailFacts }>(),
    openDecisions: [] as OpenDecision[],
    /** For the check-ins: open decisions and approvals, in-progress tasks with their threads, status changes, wake gates. */
    asks: [] as TaskFacts["decisions"],
    inProgress: [] as (TaskFacts["inProgress"][number] & { bbProjectId: string | null })[],
    statusMoves: [] as TaskFacts["statusMoves"],
    gates: null as Gate[] | null,
    /** False when a stalling task had no BB project to read gates from. */
    gatesComplete: true,
    /** When the oldest automations list behind `gates` was read. */
    gatesCheckedAt: null as number | null,
    /** Working thread → its newest event, read when the index holds nothing newer than about a day. */
    latestEvents: new Map<string, { at: number | null; readAt: number }>(),
    blockedKeys: new Set<string>(),
    /** Blocked task key → its latest observed `Blocked:` comment. */
    blockedNotes: new Map<string, BlockedNote>(),
    prs: new Map<string, PrRef>(),
    recentTerminalPrs: new Map<string, PrRef[]>(),
    observedEndings: new Map<string, NonNullable<RunSummary["observedEnding"]>>(),
    taskLabels: new Map<string, { labels: string[]; at: number }>(),
    projectNames: new Map<string, string>(),
    hostNames: new Map<string, string>(),
    unavailable: new Map<string, string>(),
    /** Plugins running when the last pass began; null when BB could not say. */
    runningPlugins: null as ReadonlySet<string> | null,
    indexedAt: null as number | null,
    pendingThreads: 0,
    /** The thread ids the last pass listed; a deleted thread drops out before the store prunes it. */
    listed: null as Set<string> | null,
    /** The machine gh runs on for Contributors: the first connected one BB enrolled. */
    githubHostId: null as string | null,
    github: { state: "unavailable", readAt: null, reason: NOT_READ_YET, repos: [], windowDays: 30, truncated: [], viewer: null, prs: [], issues: [] } as GithubFacts,
    discord: { state: "unavailable", readAt: null, reason: NOT_READ_YET } as DiscordFacts,
    /** Run root → whose Discord message started it. A run's requester never changes, so a failed read keeps these. */
    requesters: new Map<string, { name: string; githubLogin: string | null; discordId: string | null }>(),
    /** False while the Discord plugin cannot say who asked for its runs. */
    requestersKnown: false,
    /** When the contributors loop last finished a round; null before the first. */
    contributorsReadAt: null as number | null,
    /** Pull request URL → its detail read (NM-3732); only pull requests the last search returned. */
    prDetails: new Map<string, PrDetailEntry>(),
  };

  // Open pages refetch on this signal. It is sent at most once every
  // PUBLISH_GAP_MS, so a backfill cannot set every open page refetching.
  let disposed = false;
  let version = 0;
  let lastPublish = 0;
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  function changed(): void {
    if (disposed || publishTimer !== null) return;
    publishTimer = setTimeout(() => {
      publishTimer = null;
      if (disposed) return;
      lastPublish = Date.now();
      version += 1;
      bb.realtime.publish(CHANGED_CHANNEL, { version });
    }, Math.max(0, lastPublish + PUBLISH_GAP_MS - Date.now()));
  }
  bb.onDispose(() => {
    disposed = true;
    if (publishTimer !== null) clearTimeout(publishTimer);
  });

  /** Runs one source's read; a failure marks the source unavailable, but a stop is passed on. */
  async function source(name: string, signal: AbortSignal, work: () => Promise<void>): Promise<void> {
    try {
      await work();
      facts.unavailable.delete(name);
    } catch (error) {
      if (signal.aborted) throw error;
      facts.unavailable.set(name, String(error).slice(0, 300));
      bb.log.warn(`${name} unavailable: ${String(error)}`);
    }
  }

  /**
   * The other plugins the index reads, and what their facts reset to when the
   * plugin is not running. They are optional: a BB without one of them shows
   * no desks, gates, pull requests or task labels, and does not list the
   * plugin as not answering.
   */
  const COMPANIONS = {
    "Bots (desks)": { pluginId: "bots-sidebar", clear: () => void (facts.desks = new Map()) },
    Trail: { pluginId: "trail", clear: () => void (facts.trail = new Map()) },
    "Pull requests": { pluginId: "bb--github-pr-status", clear: () => {
      facts.prs = new Map();
      for (const [id, prs] of facts.recentTerminalPrs) {
        const recent = prs.filter((pr) => pr.updatedAt !== null && Date.now() - pr.updatedAt < DAY_MS);
        if (recent.length) facts.recentTerminalPrs.set(id, recent);
        else facts.recentTerminalPrs.delete(id);
      }
    } },
    // The commits already recorded stay in the store; without BB's git plugin no new ones are read.
    "Branch commits": { pluginId: "bb--git", clear: () => undefined },
    Tasks: {
      pluginId: "tasks",
      clear: () => {
        facts.openDecisions = [];
        facts.asks = [];
        facts.inProgress = [];
        facts.statusMoves = facts.statusMoves.filter((move) => Date.now() - move.at < DAY_MS);
        facts.blockedKeys = new Set();
        facts.blockedNotes = new Map();
        facts.taskLabels = new Map();
      },
    },
    Automations: { pluginId: "automations", clear: () => void (facts.gates = null) },
  } as const;
  const isRunning = (pluginId: string) => facts.runningPlugins === null || facts.runningPlugins.has(pluginId);
  async function readRunningPlugins(signal: AbortSignal): Promise<void> {
    try {
      await pace(signal);
      const { plugins } = await bb.sdk.plugins.list();
      facts.runningPlugins = new Set(plugins.filter((plugin) => plugin.status === "running").map((plugin) => plugin.id));
    } catch (error) {
      if (signal.aborted) throw error;
      // Unknown: every companion is tried, and one that fails shows as not answering.
      facts.runningPlugins = null;
    }
  }
  async function companion(name: keyof typeof COMPANIONS, signal: AbortSignal, work: () => Promise<void>): Promise<void> {
    const { pluginId, clear } = COMPANIONS[name];
    if (isRunning(pluginId)) return source(name, signal, work);
    clear();
    facts.unavailable.delete(name);
  }

  // ---------- reads from BB and other plugins; only the background service makes them ----------

  const pace = createPacer(tuning.requestGapMs);
  const callPlugin = async <T>(signal: AbortSignal, pluginId: string, method: string, input: unknown, outputSchema: z.ZodType<T>) => {
    await pace(signal);
    return bb.sdk.plugins.callRpc({ pluginId, method, input: input as never, outputSchema, signal });
  };

  function toFacts(thread: Awaited<ReturnType<typeof bb.sdk.threads.list>>[number]): ThreadFacts {
    return {
      id: thread.id,
      parentId: thread.parentThreadId,
      projectId: thread.projectId,
      environmentId: thread.environmentId,
      providerId: thread.providerId,
      title: thread.title ?? thread.titleFallback ?? "Untitled thread",
      status: thread.status,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      archivedAt: thread.archivedAt,
      originPluginId: thread.originPluginId,
      branch: thread.environmentBranchName,
      hostId: thread.environmentHostId,
      hasPendingInteraction: thread.hasPendingInteraction,
      sourceThreadId: thread.sourceThreadId ?? null,
    };
  }
  async function listThreads(archived: boolean, signal: AbortSignal): Promise<ThreadFacts[]> {
    const all: ThreadFacts[] = [];
    for (let page = 0; page < (archived ? ARCHIVED_PAGES : Number.POSITIVE_INFINITY); page += 1) {
      await pace(signal);
      const rows = await bb.sdk.threads.list({ archived, limit: 200, offset: page * 200, signal });
      all.push(...rows.map(toFacts));
      if (rows.length < 200) break;
    }
    return all;
  }
  /**
   * Reads one thread's new events, one page at a time, while `budget` allows.
   * Each page is saved with the cursor, so a thread cut off by the budget or a
   * stop resumes from there on the next pass. Returns the pages used and
   * whether the thread is caught up.
   */
  async function readEvents(thread: ThreadFacts, budget: number, signal: AbortSignal): Promise<{ pages: number; caughtUp: boolean }> {
    const cursor = store.cursor(thread.id);
    let lastSeq = cursor.lastSeq;
    let pages = 0;
    while (pages < budget) {
      await pace(signal);
      const page = (await bb.sdk.threads.events.list({
        threadId: thread.id,
        afterSeq: String(lastSeq),
        types: INDEXED_EVENT_TYPES,
        order: "asc",
        limit: String(EVENT_PAGE),
        signal,
      })) as RawEvent[];
      pages += 1;
      const slim = [];
      for (const event of page) {
        const entry = slimEvent(event, { hasParent: thread.parentId !== null });
        if (entry !== null) slim.push(entry);
        lastSeq = Math.max(lastSeq, Number(event.seq));
      }
      const caughtUp = page.length < EVENT_PAGE;
      store.appendEvents(thread.id, slim, { lastSeq, readUpdatedAt: caughtUp ? thread.updatedAt : cursor.readUpdatedAt });
      if (caughtUp) return { pages, caughtUp: true };
    }
    return { pages, caughtUp: false };
  }
  const needsRead = (thread: ThreadFacts, cursors: Map<string, { readUpdatedAt: number }>) =>
    isWorking(thread) || (cursors.get(thread.id)?.readUpdatedAt ?? 0) < thread.updatedAt;

  async function readNames(): Promise<void> {
    const [projects, hosts] = await Promise.all([bb.sdk.projects.list(), bb.sdk.hosts.list()]);
    facts.projectNames = new Map(projects.map((project) => [project.id, project.name]));
    facts.hostNames = new Map(hosts.map((entry) => [entry.id, (entry as { name?: string }).name ?? entry.id]));
    const connected = (hosts as { id: string; status?: string; createdAt?: number }[])
      .filter((entry) => entry.status !== "disconnected")
      .sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0));
    facts.githubHostId = connected[0]?.id ?? null;
  }
  async function readDesks(signal: AbortSignal): Promise<void> {
    const { bots } = await callPlugin(signal, "bots-sidebar", "bots_list", null, botsSchema);
    facts.desks = new Map(
      bots.filter((bot) => typeof bot.mainThreadId === "string").map((bot) => [bot.mainThreadId!, { threadId: bot.mainThreadId!, botName: bot.name }]),
    );
  }
  function trailFacts(view: { needsYou: boolean; steps: z.infer<typeof trailStepSchema>[] }): TrailFacts {
    const gate = view.steps.find((step) => step.gate && step.request !== null && step.endedAt === null);
    const steps: TrailStep[] = view.steps.map((step) => ({ title: step.title, gate: step.gate, startedAt: step.startedAt, endedAt: step.endedAt, request: step.request }));
    return { needsYou: view.needsYou, gateSummary: gate?.request?.summary ?? null, steps };
  }
  /** Threads whose Trail view failed on its own, and when; skipped for TRAIL_BROKEN_MS. */
  const trailBroken = new Map<string, number>();
  /**
   * Trail views in batches of 20. A batch the Trail plugin cannot serve is
   * halved until each thread it fails on stands alone, so a bad thread costs
   * a few extra calls once, then is skipped for a while. Past TRAIL_FAILURES
   * failed calls in one batch the plugin itself is taken to be down and the
   * read stops.
   */
  async function readTrail(threadIds: readonly string[], signal: AbortSignal): Promise<Map<string, TrailFacts>> {
    const result = new Map<string, TrailFacts>();
    const now = Date.now();
    for (const [id, at] of trailBroken) if (now - at > TRAIL_BROKEN_MS) trailBroken.delete(id);
    threadIds = threadIds.filter((id) => !trailBroken.has(id));
    for (let start = 0; start < threadIds.length; start += 20) {
      let failures = 0;
      const read = async (keys: readonly string[]): Promise<void> => {
        try {
          const views = await callPlugin(signal, "trail", "trail_view", { keys }, trailViewSchema);
          for (const [id, view] of Object.entries(views)) if (view !== null) result.set(id, trailFacts(view));
        } catch (error) {
          if (signal.aborted || (failures += 1) > TRAIL_FAILURES) throw error;
          if (keys.length === 1) {
            // This thread's view fails in the Trail plugin; its gates stay unknown for a while.
            trailBroken.set(keys[0]!, Date.now());
            bb.log.warn(`Trail view for ${keys[0]} fails; skipped for ${TRAIL_BROKEN_MS / 60_000} min: ${String(error).slice(0, 200)}`);
            return;
          }
          const half = Math.ceil(keys.length / 2);
          await read(keys.slice(0, half));
          await read(keys.slice(half));
        }
      };
      await read(threadIds.slice(start, start + 20));
    }
    return result;
  }
  // Separate budgets ensure a busy hot set cannot starve PRs whose threads went idle.
  const hotPrReadAt = new Map<string, number>();
  const coldPrReadAt = new Map<string, number>();
  async function readPrs(threads: readonly ThreadFacts[], now: number, signal: AbortSignal): Promise<void> {
    const indexed = new Set(threads.map((thread) => thread.environmentId));
    const hot = new Set(threads.filter((thread) => now - thread.updatedAt < HOT_MS)
      .map((thread) => thread.environmentId).filter((id): id is string => id !== null));
    const next = new Map(facts.prs);
    const history = new Map<string, PrRef[]>();
    for (const [id, records] of facts.recentTerminalPrs) {
      const recent = records.filter((pr) => pr.updatedAt !== null && now - pr.updatedAt < DAY_MS);
      if (recent.length) history.set(id, recent);
    }
    const cold: string[] = [];
    for (const [id, pr] of next) {
      if (!indexed.has(id)) next.delete(id);
      else if (!hot.has(id)) {
        if (pr.state === "draft" || pr.state === "open") cold.push(id);
        else if (pr.updatedAt === null || now - pr.updatedAt >= DAY_MS) next.delete(id);
      }
    }
    for (const id of hotPrReadAt.keys()) if (!hot.has(id)) hotPrReadAt.delete(id);
    for (const id of coldPrReadAt.keys()) if (!next.has(id) || hot.has(id)) coldPrReadAt.delete(id);
    const oldestFirst = (attempts: Map<string, number>) => (a: string, b: string) => (attempts.get(a) ?? 0) - (attempts.get(b) ?? 0);
    const hotKeys = [...hot].sort(oldestFirst(hotPrReadAt)).slice(0, 200);
    const coldKeys = cold.filter((id) => now - (coldPrReadAt.get(id) ?? 0) >= LABEL_TTL_MS)
      .sort(oldestFirst(coldPrReadAt)).slice(0, 20);
    for (const [keys, attempts] of [[hotKeys, hotPrReadAt], [coldKeys, coldPrReadAt]] as const) {
      if (keys.length === 0) continue;
      for (const id of keys) attempts.set(id, now);
      const result = await callPlugin(signal, "bb--github-pr-status", "pullRequests", { keys }, prResultSchema);
      for (const [environmentId, entry] of Object.entries(result)) {
        if (!("pullRequest" in entry)) {
          if (entry.outcome === "absent") next.delete(environmentId);
          continue;
        }
        const pr = entry.pullRequest;
        const checks = pr.checks ?? null;
        const record: PrRef = {
          number: pr.number,
          title: pr.title,
          url: pr.url,
          state: pr.state,
          inMergeQueue: pr.inMergeQueue === true,
          updatedAt: pr.updatedAt == null || !Number.isFinite(Date.parse(pr.updatedAt)) ? null : Date.parse(pr.updatedAt),
          checks:
            checks === null
              ? null
              : { state: checks.state, total: checks.totalCount, passed: checks.passedCount, failed: checks.failedCount, pending: checks.pendingCount },
        };
        const previous = next.get(environmentId);
        next.set(environmentId, record);
        // A second read of a closed PR (including a later edit) is the same observation.
        if (previous?.url === record.url && previous.state === record.state && previous.updatedAt !== null) continue;
        if ((record.state === "merged" || record.state === "closed") && record.updatedAt !== null && now - record.updatedAt < DAY_MS) {
          const recent = history.get(environmentId) ?? [];
          if (!recent.some((past) => past.url === record.url && past.state === record.state && past.updatedAt === record.updatedAt)) recent.push(record);
          history.set(environmentId, recent);
        }
      }
    }
    facts.recentTerminalPrs = history;
    facts.prs = next;
  }

  /**
   * Record the commits on each open pull request's branch, so verification
   * rows that ran outside the run's worktrees (an orb, CI, an imported
   * command) join the run by head. Each environment is read again only after
   * COMMITS_TTL_MS; what a branch held stays recorded after a rebase or merge.
   */
  const commitsReadAt = new Map<string, number>();
  async function readCommits(signal: AbortSignal): Promise<void> {
    const now = Date.now();
    const due = [...facts.prs]
      .filter(([environmentId, pr]) => (pr.state === "open" || pr.state === "draft") && now - (commitsReadAt.get(environmentId) ?? 0) >= COMMITS_TTL_MS)
      .map(([environmentId]) => environmentId);
    for (let start = 0; start < due.length; start += 20) {
      const keys = due.slice(start, start + 20);
      const result = await callPlugin(signal, "bb--git", "status", { keys }, gitStatusSchema);
      for (const environmentId of keys) {
        commitsReadAt.set(environmentId, now);
        const workspace = result[environmentId]?.outcome === "available" ? result[environmentId]?.workspace : null;
        if (workspace == null) continue;
        const shas = [workspace.checkout?.headSha ?? "", ...(workspace.mergeBase?.commits ?? []).map((commit) => commit.sha)].filter((sha) => SHA.test(sha));
        if (shas.length > 0) store.putCommits(environmentId, [...new Set(shas)].slice(0, 200), now);
      }
    }
    for (const environmentId of commitsReadAt.keys()) if (!facts.prs.has(environmentId)) commitsReadAt.delete(environmentId);
  }

  // Tasks: projects and labels change rarely, so they are cached for a few minutes.
  const tasksCall = <T>(signal: AbortSignal, method: string, input: unknown, schema: z.ZodType<T>) => callPlugin(signal, "tasks", method, input, schema);
  let trackerCache: { at: number; projects: { id: string; prefix: string; linkedBbProjectId?: string | null; labels: Map<string, string> }[] } | null = null;
  async function trackers(signal: AbortSignal) {
    if (trackerCache !== null && Date.now() - trackerCache.at < LABEL_TTL_MS) return trackerCache.projects;
    const { projects } = await tasksCall(signal, "listProjects", {}, z.object({ projects: z.array(tasksProjectSchema) }));
    const withLabels = [];
    for (const project of projects) {
      const { labels } = await tasksCall(signal, "listLabels", { projectId: project.id }, z.object({ labels: z.array(z.object({ id: z.string(), name: z.string() })) }));
      withLabels.push({ ...project, labels: new Map(labels.map((label) => [label.id, label.name.toLowerCase()])) });
    }
    trackerCache = { at: Date.now(), projects: withLabels };
    return withLabels;
  }
  const labelId = (labels: Map<string, string>, name: string) => [...labels.entries()].find(([, label]) => label === name)?.[0];
  async function listTasks(signal: AbortSignal, input: Record<string, unknown>): Promise<Task[]> {
    const tasks: Task[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const result: { tasks: Task[]; nextCursor: string | null } = await tasksCall(
        signal,
        "listTasks",
        { ...input, limit: 500, ...(cursor === null ? {} : { cursor }) },
        z.object({ tasks: z.array(taskSchema), nextCursor: z.string().nullable().catch(null) }),
      );
      tasks.push(...result.tasks);
      cursor = result.nextCursor;
      if (cursor === null) break;
    }
    return tasks;
  }
  const taskById = new Map<string, string>();
  async function keyOfTask(signal: AbortSignal, taskId: string): Promise<string | null> {
    const cached = taskById.get(taskId);
    if (cached !== undefined) return cached;
    const { task } = await tasksCall(signal, "getTask", { taskId }, z.object({ task: taskSchema.nullable() }));
    if (task !== null) taskById.set(taskId, task.key);
    return task?.key ?? null;
  }
  const taskByKeyCache = new Map<string, { at: number; task: Task | null }>();
  async function taskByKey(signal: AbortSignal, key: string): Promise<Task | null> {
    const cached = taskByKeyCache.get(key);
    if (cached !== undefined && Date.now() - cached.at < TASK_TTL_MS) return cached.task;
    const { task } = await tasksCall(signal, "getTaskByKey", { taskKey: key }, z.object({ task: taskSchema.nullable() }));
    taskByKeyCache.set(key, { at: Date.now(), task });
    return task;
  }
  type StatusChange = NonNullable<ReturnType<typeof statusChangeIn>> & { at: number };
  /** A task's status changes from its system comments, newest last. */
  function statusChanges(comments: readonly z.infer<typeof commentSchema>[], now: number): StatusChange[] {
    const changes: StatusChange[] = [];
    for (const comment of comments) {
      if (comment.kind !== "system") continue;
      const change = statusChangeIn(comment.body);
      const at = Date.parse(comment.createdAt);
      if (change !== null && at <= now && now - at < DAY_MS) changes.push({ ...change, at });
    }
    return changes.sort((left, right) => left.at - right.at);
  }
  // listComments takes only taskId. Cache derived facts, never comment bodies.
  const commentFacts = new Map<string, {
    at: number; updatedAt: string; latest: number; note: BlockedNote | null; changes: StatusChange[];
  }>();
  const commentAttempt = new Map<string, number>();
  /** In-progress task id → its attached threads, read again after LABEL_TTL_MS. */
  const taskThreadsCache = new Map<string, { at: number; threads: TaskThread[] }>();
  const threadListAttempt = new Map<string, number>();
  const lookupCache = new Map<string, { at: number; state: AttachmentState | null }>();
  let missingThreads = new Map<string, AttachmentState>();
  async function resolveAttachments(ids: Set<string>, now: number, signal: AbortSignal) {
    for (const id of lookupCache.keys()) if (!ids.has(id)) lookupCache.delete(id);
    const lastAttempt = (id: string) => lookupCache.get(id)?.at ?? 0;
    const due = [...ids].filter((id) => now - lastAttempt(id) >= LABEL_TTL_MS).sort((a, b) => lastAttempt(a) - lastAttempt(b));
    for (const threadId of due.slice(0, 20)) {
      await pace(signal);
      let state: AttachmentState | null = null;
      let found = false;
      try {
        const row = await bb.sdk.threads.get({ threadId, signal });
        found = true;
        const deleted = row.deletedAt != null;
        const archived = !deleted && row.archivedAt != null;
        let live = false;
        if (!deleted && !archived) {
          live = isWorking(row);
          if (!live) {
            await pace(signal);
            live = (await bb.sdk.threads.interactions.list({ threadId, signal })).length > 0;
          }
        }
        state = { live, archived, deleted,
          projectId: row.projectId, movedAt: Math.max(row.updatedAt, row.deletedAt ?? 0, row.archivedAt ?? 0) };
      } catch (error) {
        if (signal.aborted) throw error;
        if (!found && typeof error === "object" && error !== null &&
            (("code" in error && error.code === "thread_not_found") || ("status" in error && error.status === 404))) {
          state = { live: false, archived: false, deleted: true, projectId: null, movedAt: 0 };
        }
      }
      lookupCache.set(threadId, { at: now, state });
    }
    missingThreads = new Map([...lookupCache].flatMap(([id, entry]) =>
      entry.state && now - entry.at < LABEL_TTL_MS ? [[id, entry.state] as const] : []));
  }
  const uploadCache = new Map<string, { at: number; latest: number | null }>();
  const fileDatesSchema = z.object({ attachments: z.array(z.object({ createdAt: z.string() })) });
  async function readUploads(signal: AbortSignal, tasks: Task[], now: number) {
    const lastAttempt = (task: Task) => uploadCache.get(task.id)?.at ?? 0;
    const due = tasks.filter((task) => now - lastAttempt(task) >= LABEL_TTL_MS).sort((a, b) => lastAttempt(a) - lastAttempt(b));
    for (const task of due.slice(0, COMMENT_READS)) {
      let latest = 0;
      try {
        for (const input of [{ taskId: task.id }, { commentsOfTaskId: task.id }]) {
          const { attachments } = await tasksCall(signal, "listAttachments", input, fileDatesSchema);
          for (const file of attachments) latest = Math.max(latest, Date.parse(file.createdAt) || 0);
        }
        uploadCache.set(task.id, { at: now, latest });
      } catch (error) {
        if (signal.aborted) throw error;
        uploadCache.set(task.id, { at: now, latest: null });
      }
    }
  }
  /** Tasks the hot threads name, as last read; kept between their label refreshes. */
  const hotTasks = new Map<string, Task>();

  async function readTaskFacts(signal: AbortSignal, hotKeys: readonly string[]): Promise<void> {
    const projects = await trackers(signal);
    const asks = new Map<string, { task: Task; labels: string[] }>();
    const blocked = new Set<string>();
    const inProgress: { task: Task; bbProjectId: string | null }[] = [];
    /** Every open task this pass saw, by key: the ones whose status changes it looks for. */
    const seen = new Map<string, Task>();
    for (const project of projects) {
      for (const name of ["decision", "approval"]) {
        const label = labelId(project.labels, name);
        if (label === undefined) continue;
        for (const task of await listTasks(signal, { projectId: project.id, labelIds: [label], statuses: OPEN_STATUSES })) {
          seen.set(task.key, task);
          const entry = asks.get(task.key) ?? { task, labels: [] };
          entry.labels.push(name);
          asks.set(task.key, entry);
        }
      }
      const blockedLabel = labelId(project.labels, "blocked");
      if (blockedLabel !== undefined) {
        for (const task of await listTasks(signal, { projectId: project.id, labelIds: [blockedLabel], statuses: OPEN_STATUSES })) {
          blocked.add(task.key);
          seen.set(task.key, task);
        }
      }
      for (const task of await listTasks(signal, { projectId: project.id, statuses: ["in_progress"] })) {
        seen.set(task.key, task);
        inProgress.push({ task, bbProjectId: project.linkedBbProjectId ?? null });
      }
    }
    const decisions: OpenDecision[] = [];
    const askFacts: TaskFacts["decisions"][number][] = [];
    for (const { task, labels } of asks.values()) {
      const parentKey = task.parentTaskId === null ? null : await keyOfTask(signal, task.parentTaskId);
      if (labels.includes("decision")) decisions.push({ key: task.key, title: task.title, parentKey });
      askFacts.push({
        key: task.key,
        title: task.title,
        labels,
        dueDate: task.dueDate,
        createdAt: Date.parse(task.createdAt),
        parentKey,
        asker: askerIn(task.description),
      });
    }
    facts.openDecisions = decisions;
    facts.asks = askFacts;
    facts.blockedKeys = blocked;
    for (const key of facts.blockedNotes.keys()) if (!blocked.has(key)) facts.blockedNotes.delete(key);

    // Each in-progress task's attached threads, a bounded number of lists per pass.
    const now = Date.now();
    const lastAttempt = (id: string) => threadListAttempt.get(id) ?? 0;
    const dueLists = inProgress.filter(({ task }) => now - lastAttempt(task.id) >= LABEL_TTL_MS)
      .sort((a, b) => lastAttempt(a.task.id) - lastAttempt(b.task.id));
    for (const { task } of dueLists.slice(0, TASK_THREAD_READS)) {
      threadListAttempt.set(task.id, now);
      try {
        const { taskThreads } = await tasksCall(signal, "listTaskThreads", { taskId: task.id }, z.object({ taskThreads: z.array(taskThreadSchema) }));
        taskThreadsCache.set(task.id, { at: now, threads: taskThreads });
      } catch (error) {
        taskThreadsCache.delete(task.id);
        if (signal.aborted) throw error;
      }
    }
    const open = new Set(inProgress.map(({ task }) => task.id));
    for (const id of taskThreadsCache.keys()) if (!open.has(id)) taskThreadsCache.delete(id);
    for (const id of threadListAttempt.keys()) if (!open.has(id)) threadListAttempt.delete(id);
    for (const id of uploadCache.keys()) if (!open.has(id)) uploadCache.delete(id);
    const missing = new Set<string>();
    for (const entry of taskThreadsCache.values()) {
      if (now - entry.at >= LABEL_TTL_MS) continue;
      for (const { threadId } of entry.threads) if (!built?.index.byId.has(threadId)) missing.add(threadId);
    }
    await resolveAttachments(missing, now, signal);
    // A task whose threads are not read yet is left out rather than guessed.
    facts.inProgress = inProgress.flatMap(({ task, bbProjectId }) => {
      const entry = taskThreadsCache.get(task.id);
      if (!entry || now - entry.at >= LABEL_TTL_MS) return [];
      const threads = entry.threads;
      return [
        {
          key: task.key,
          title: task.title,
          updatedAt: Date.parse(task.updatedAt),
          bbProjectId,
          threads: threads.map((thread) => ({ threadId: thread.threadId, title: thread.title, liveStatus: thread.liveStatus, updatedAt: Date.parse(thread.updatedAt) || 0 })),
        },
      ];
    });

    for (const key of hotKeys) {
      const cached = facts.taskLabels.get(key);
      if (cached !== undefined && now - cached.at < LABEL_TTL_MS) continue;
      const task = await taskByKey(signal, key);
      if (task === null) hotTasks.delete(key);
      else hotTasks.set(key, task);
      const project = projects.find((entry) => key.startsWith(`${entry.prefix}-`));
      facts.taskLabels.set(key, { labels: task === null || project === undefined ? [] : task.labelIds.map((id) => project.labels.get(id) ?? "").filter(Boolean), at: now });
    }
    const hot = new Set(hotKeys);
    for (const key of hotTasks.keys()) if (!hot.has(key)) hotTasks.delete(key);

    for (const task of hotTasks.values()) if (!seen.has(task.key)) seen.set(task.key, task);
    const draft = built === null ? [] : buildCheckIns(built.index, built.runs, { ...taskFacts(), gates: [] }).inProgress;
    const candidates = new Set(draft.filter((task) => isStalledTask(task, now + LABEL_TTL_MS)).map((task) => task.key));
    const due = [...seen.values()].filter((task) => {
      const entry = commentFacts.get(task.key);
      if (blocked.has(task.key) || candidates.has(task.key)) {
        return !entry || entry.updatedAt !== task.updatedAt || now - entry.at >= LABEL_TTL_MS;
      }
      return now - Date.parse(task.updatedAt) < DAY_MS && entry?.updatedAt !== task.updatedAt;
    }).sort((a, b) => (commentAttempt.get(a.key) ?? 0) - (commentAttempt.get(b.key) ?? 0));
    for (const task of due.slice(0, COMMENT_READS)) {
      commentAttempt.set(task.key, now);
      try {
        const { comments } = await tasksCall(signal, "listComments", { taskId: task.id }, z.object({ comments: z.array(commentSchema) }));
        const latest = comments.reduce((at, comment) => Math.max(at, Date.parse(comment.createdAt) || 0), 0);
        commentFacts.set(task.key, { at: now, updatedAt: task.updatedAt, latest, note: latestBlockedNote(comments), changes: statusChanges(comments, now) });
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    for (const key of commentAttempt.keys()) if (!seen.has(key)) {
      commentAttempt.delete(key);
      commentFacts.delete(key);
    }
    const uploadDue = inProgress.filter(({ task }) => candidates.has(task.key) &&
      now + LABEL_TTL_MS - (commentFacts.get(task.key)?.latest ?? 0) >= DAY_MS);
    const uploadKeys = new Set(uploadDue.map(({ task }) => task.key));
    await readUploads(signal, uploadDue.map(({ task }) => task), now);
    facts.inProgress = facts.inProgress.flatMap((task) => {
      const entry = commentFacts.get(task.key);
      if (candidates.has(task.key) && (!entry || now - entry.at >= LABEL_TTL_MS || entry.updatedAt !== seen.get(task.key)?.updatedAt)) return [];
      const files = uploadCache.get(seen.get(task.key)!.id);
      if (uploadKeys.has(task.key) && (!files || files.latest === null || now - files.at >= LABEL_TTL_MS)) return [];
      return [{ ...task, updatedAt: Math.max(task.updatedAt, entry?.latest ?? 0, files?.latest ?? 0) }];
    });
    const moves: TaskFacts["statusMoves"][number][] = [];
    for (const task of seen.values()) {
      const entry = commentFacts.get(task.key);
      if (!entry) continue;
      if (blocked.has(task.key) && entry.note !== null) facts.blockedNotes.set(task.key, entry.note);
      else facts.blockedNotes.delete(task.key);
      const recent = entry.changes.filter((change) => change.at <= now && now - change.at < DAY_MS);
      const latest = recent.at(-1);
      if (latest !== undefined) moves.push({ key: task.key, title: task.title, ...latest, changes: recent.length, changeTimes: recent.map((change) => change.at) });
    }
    // A task may leave the open lists during the day. Its observed moves still happened.
    const latestByKey = new Map(facts.statusMoves.filter((move) => now - move.at < DAY_MS).map((move) => [move.key, move]));
    for (const move of moves) if (move.at >= (latestByKey.get(move.key)?.at ?? 0)) latestByKey.set(move.key, move);
    facts.statusMoves = [...latestByKey.values()];
  }

  /** The task facts the check-ins are built from. */
  const taskFacts = (): TaskFacts => ({
    missingThreads,
    decisions: facts.asks,
    inProgress: facts.inProgress,
    gates: facts.gates,
    gatesComplete: facts.gatesComplete,
    gatesCheckedAt: facts.gatesCheckedAt,
    statusMoves: facts.statusMoves,
  });

  /**
   * Enabled automations, for the wake gates that keep an in-progress task off
   * Stalled. Automations has no lighter list for script gates: a project's
   * list carries every automation it ever had, with its name, trigger and
   * execution, environment included. It is read only while some task would
   * read as stalled within GATES_TTL_MS without a gate, only for the projects
   * of those tasks and their threads, and each project at most once per
   * GATES_TTL_MS, however the stalling tasks change. Only each automation's
   * name, health, mode and re-prompted thread are inspected; nothing else
   * is kept, logged or returned.
   */
  const gateCache = new Map<string, { at: number; gates: Gate[] }>();
  async function readGates(signal: AbortSignal): Promise<void> {
    if (built === null) return;
    const now = Date.now();
    const draft = buildCheckIns(built.index, built.runs, { ...taskFacts(), gates: [] });
    const due = new Map<string, string[]>();
    for (const task of draft.inProgress) {
      if (!isStalledTask(task, now + GATES_TTL_MS)) continue;
      const recipients = task.threads.filter((thread) => !thread.deleted && !thread.archived);
      if (recipients.length) due.set(task.key, recipients.map((thread) => thread.threadId));
    }
    if (due.size === 0) {
      // No task is near stalling, so no gate can change what Stalled shows.
      facts.gates = [];
      facts.gatesComplete = true;
      facts.gatesCheckedAt = null;
      return;
    }
    // Unknown until every list below is read; a failed read leaves it unknown.
    facts.gates = null;
    const projects = new Set<string>();
    let placed = true;
    for (const task of facts.inProgress) {
      const recipients = due.get(task.key);
      if (!recipients) continue;
      const own = new Set<string>();
      if (task.bbProjectId !== null) own.add(task.bbProjectId);
      for (const id of recipients) {
        const projectId = built.index.byId.get(id)?.projectId ?? missingThreads.get(id)?.projectId;
        if (projectId != null) own.add(projectId);
      }
      for (const projectId of own) projects.add(projectId);
      // A task with no BB project of its own and no indexed thread has nowhere to look for its gate.
      if (own.size === 0) placed = false;
    }
    const gates: Gate[] = [];
    let checkedAt: number | null = null;
    for (const projectId of projects) {
      let cached = gateCache.get(projectId);
      if (cached === undefined || now - cached.at >= GATES_TTL_MS) {
        const automations = await callPlugin(signal, "automations", "automations_list", { projectId }, automationsSchema);
        const healthy = automations.flatMap(({ name, enabled, problem, execution }) => {
          if (!enabled || problem !== undefined || execution == null) return [];
          return [{ name, mode: execution.mode, targetThreadId: execution.targetThreadId ?? null }];
        });
        cached = { at: now, gates: healthy };
        gateCache.set(projectId, cached);
      }
      gates.push(...cached.gates);
      checkedAt = checkedAt === null ? cached.at : Math.min(checkedAt, cached.at);
    }
    facts.gates = gates;
    facts.gatesComplete = placed;
    facts.gatesCheckedAt = checkedAt;
  }

  /**
   * The newest event of a working thread that has had no turn, request or
   * question in about a day. The index keeps no events inside a turn, so this
   * is what tells a long turn from a hung one. A bounded number per pass, each
   * thread at most once per LATEST_EVENT_TTL_MS.
   */
  async function readLatestEvents(threads: readonly ThreadFacts[], signal: AbortSignal): Promise<void> {
    const now = Date.now();
    const working = threads.filter(isWorking);
    const activeIds = new Set(working.map((thread) => thread.id));
    for (const id of facts.latestEvents.keys()) if (!activeIds.has(id)) facts.latestEvents.delete(id);
    const lastAttempt = (id: string) => facts.latestEvents.get(id)?.readAt ?? 0;
    const due = working.filter((thread) => {
      const activity = activities.get(thread.id)?.activity;
      const indexed = activity === undefined ? thread.createdAt : lastIndexedAt(thread, activity);
      return now - indexed >= CHECK_IN_DAY_MS - 60 * 60_000 && now - lastAttempt(thread.id) >= LATEST_EVENT_TTL_MS;
    }).sort((a, b) => lastAttempt(a.id) - lastAttempt(b.id));
    let failures = 0;
    for (const thread of due.slice(0, LATEST_EVENT_READS)) {
      await pace(signal);
      let at = Number.NaN;
      try {
        const [event] = (await bb.sdk.threads.events.list({ threadId: thread.id, order: "desc", limit: "1", signal })) as RawEvent[];
        if (event !== undefined) at = typeof event.createdAt === "number" ? event.createdAt : Date.parse(event.createdAt);
      } catch (error) {
        if (signal.aborted) throw error;
        failures++;
      }
      facts.latestEvents.set(thread.id, { at: Number.isFinite(at) ? at : null, readAt: now });
    }
    if (failures) throw new Error(`${failures} latest-event reads failed`);
  }

  // ---------- the index: built only in the background service ----------

  /** The last index the service built, with its run list and check-ins; handlers only read this. */
  let built: { index: Index; runs: RunSummary[]; checkIns: CheckIns } | null = null;
  /** Each thread's activity and what it was derived from, so a rebuild re-reads only threads with new events. */
  const activities = new Map<string, { stamp: string; activity: ThreadActivity }>();
  let rebuilding: Promise<void> | null = null;
  let rebuildAgain = false;

  /** Rebuilds the index from the store; concurrent requests share one rebuild and one rerun. */
  function rebuild(signal: AbortSignal): Promise<void> {
    if (rebuilding !== null) {
      rebuildAgain = true;
      return rebuilding;
    }
    rebuilding = (async () => {
      do {
        rebuildAgain = false;
        await rebuildOnce(signal);
      } while (rebuildAgain);
    })().finally(() => {
      rebuilding = null;
    });
    return rebuilding;
  }
  async function rebuildOnce(signal: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    const listed = facts.listed;
    const threads = store.threads().filter((thread) => listed === null || listed.has(thread.id));
    const cursors = store.cursors();
    const stamps = new Map<string, string>();
    const stale: ThreadFacts[] = [];
    for (const thread of threads) {
      const stamp = `${cursors.get(thread.id)?.lastSeq ?? 0}:${isWorking(thread) ? "open" : "settled"}`;
      stamps.set(thread.id, stamp);
      if (activities.get(thread.id)?.stamp !== stamp) stale.push(thread);
    }
    for (const id of activities.keys()) if (!stamps.has(id)) activities.delete(id);
    // Derived in small chunks with a yield between them, so handlers answer during a large rebuild.
    for (let start = 0; start < stale.length; start += REBUILD_CHUNK) {
      signal.throwIfAborted();
      const chunk = stale.slice(start, start + REBUILD_CHUNK);
      const events = store.events(chunk.map((thread) => thread.id));
      for (const thread of chunk) {
        activities.set(thread.id, { stamp: stamps.get(thread.id)!, activity: deriveActivity(thread.id, events.get(thread.id) ?? [], !isWorking(thread)) });
      }
      await yieldToHandlers();
    }
    signal.throwIfAborted();
    const derivedAt = Date.now();
    const now = Date.now();
    const trail = new Map(facts.trail);
    for (const [id, entry] of facts.pageTrail) {
      if (now - entry.at > PAGE_EXTRAS_TTL_MS * 3) facts.pageTrail.delete(id);
      else trail.set(id, entry.trail);
    }
    const index = buildIndex({
      now,
      threads,
      activities: new Map([...activities].map(([id, entry]) => [id, entry.activity])),
      desks: facts.desks,
      projectNames: facts.projectNames,
      hostNames: facts.hostNames,
      trail,
      openDecisions: facts.openDecisions,
      blockedKeys: facts.blockedKeys,
      blockedNotes: new Map(facts.blockedNotes),
      prs: facts.prs,
      recentTerminalPrs: facts.recentTerminalPrs,
      observedEndings: facts.observedEndings,
      taskLabels: new Map([...facts.taskLabels.entries()].map(([key, entry]) => [key, entry.labels])),
      latestEvents: new Map([...facts.latestEvents].flatMap(([id, entry]) => (entry.at === null ? [] : [[id, entry.at] as const]))),
      requesters: facts.requesters,
      requestersKnown: facts.requestersKnown,
      prEndings: new Map(facts.github.prs.flatMap((pr) => (pr.endedAt === null ? [] : [[pr.url, pr.endedAt] as const]))),
    });
    const runs = listRuns(index);
    built = { index, runs, checkIns: buildCheckIns(index, runs, taskFacts()) };
    const tookMs = Date.now() - startedAt;
    if (stale.length > 0 || tookMs > 250) {
      bb.log.info(`index rebuilt: ${threads.length} threads, ${stale.length} re-derived in ${derivedAt - startedAt} ms, ${built.runs.length} runs, ${tookMs} ms in all`);
    }
    changed();
  }

  // ---------- Contributors: Discord and GitHub, read in the background ----------

  /** A deadline for one read, on top of the service's own stop. */
  const deadline = (signal: AbortSignal, ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  /** Logs a source's failure once per distinct detail: an unchanged failure would repeat every round. */
  const logged = new Map<string, string>();
  function logOnce(source: string, detail: string): void {
    if (logged.get(source) === detail) return;
    logged.set(source, detail);
    bb.log.warn(`${source}: ${detail}`);
  }

  /**
   * The Discord plugin's reply threads and the requesters of the runs it
   * started. A plugin that is not running, throws, or answers
   * `available: false` reads as unavailable; requests that read while the
   * run authors do not read as partial. A failure never clears requesters
   * already known: it leaves the rest unknown.
   */
  async function readDiscord(outer: AbortSignal): Promise<void> {
    const signal = deadline(outer, DISCORD_DEADLINE_MS);
    const unavailable = (reason: string) => {
      facts.discord = { state: "unavailable", readAt: facts.discord.readAt, reason: reason.slice(0, 200) };
      facts.requestersKnown = false;
    };
    if (!isRunning(DISCORD_PLUGIN)) return unavailable("The Discord plugin is not running");
    try {
      const windowDays = (await settings.get()).githubWindowDays;
      const result = await callPlugin(signal, DISCORD_PLUGIN, "contributors.threads", { sinceMs: Date.now() - windowDays * DAY_MS }, contributorThreadsSchema);
      // The contract's reason is written for people to read.
      if (!result.available) return unavailable(result.reason);
      const threads: DiscordThreadIn[] = result.threads.flatMap((entry) => {
        const parsed = discordThreadSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      });
      const runThreadIds = (built?.runs ?? []).map((run) => run.rootId).slice(0, REQUESTER_IDS_MAX);
      const authors = runThreadIds.length === 0 ? {} : await callPlugin(signal, DISCORD_PLUGIN, "starts.authors", { runThreadIds }, startAuthorsSchema);
      if ("available" in authors && authors.available === false) {
        const reason = String(authors.reason).slice(0, 200);
        facts.discord = { state: "partial", readAt: Date.now(), reason: `Who asked for the runs Discord started is unavailable: ${reason}`, threads };
        facts.requestersKnown = false;
        return;
      }
      const record = authors as Record<string, { authorId: string; authorName: string | null; githubLogin: string | null }>;
      const requesters = new Map(facts.requesters);
      for (const [rootId, author] of Object.entries(record)) {
        requesters.set(rootId, { name: author.authorName?.trim() || discordFallbackName(author.authorId), githubLogin: author.githubLogin?.toLowerCase() ?? null, discordId: author.authorId });
      }
      // Runs that left the index drop out; the rest keep what is known.
      const live = new Set(built?.runs.map((run) => run.rootId) ?? []);
      for (const rootId of requesters.keys()) if (!live.has(rootId)) requesters.delete(rootId);
      facts.requesters = requesters;
      facts.requestersKnown = true;
      facts.discord = { state: "ok", readAt: Date.now(), reason: null, threads };
    } catch (error) {
      if (outer.aborted) throw error;
      logOnce("Discord contributors unavailable", String(error));
      unavailable(DISCORD_NO_ANSWER);
    }
  }

  let githubKey = "";
  let githubTriedAt = 0;
  /** The pull request URLs the index has seen, for the default repositories. */
  function knownPrUrls(): string[] {
    return [...[...facts.prs.values()].map((pr) => pr.url), ...[...facts.recentTerminalPrs.values()].flatMap((prs) => prs.map((pr) => pr.url))];
  }
  /** A promise that settles when `promise` does, or rejects when `signal` aborts first: a host call that never answers cannot hold the loop. */
  function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }
  /**
   * Each configured repository's pull requests and issues, through `gh` on
   * the host worker. Any repository failing makes GitHub unavailable with
   * one of four fixed reasons: a partial read would undercount people. What
   * gh or GitHub said goes to the log only.
   */
  async function readGithub(outer: AbortSignal): Promise<void> {
    const current = await settings.get();
    const windowDays = current.githubWindowDays;
    const configured = parseGithubRepos(current.githubRepos);
    const repos = configured.ok && configured.repos.length > 0 ? configured.repos : reposFromUrls(knownPrUrls());
    const base = { repos, windowDays, truncated: [] as string[], viewer: null, prs: [], issues: [] };
    if (!configured.ok) {
      facts.github = { ...base, state: "off", readAt: null, reason: `The GitHub repositories setting is not valid: ${configured.problem}` };
      return;
    }
    if (repos.length === 0) {
      facts.github = { ...base, state: "off", readAt: null, reason: "No GitHub repositories: set them in the plugin settings, or wait for a run's pull request" };
      return;
    }
    const key = JSON.stringify([repos, windowDays]);
    if (key === githubKey && Date.now() - githubTriedAt < GITHUB_TTL_MS) return;
    githubKey = key;
    githubTriedAt = Date.now();
    const failed = (failure: GithubFailure, repo: string, detail: string) => {
      logOnce("GitHub read for Contributors failed", `${repo}: ${failure}: ${detail}`);
      facts.github = { ...base, state: "unavailable", readAt: facts.github.readAt, reason: GITHUB_FAILURES[failure] };
    };
    const hostId = facts.githubHostId;
    if (hostId === null) {
      facts.github = { ...base, state: "unavailable", readAt: facts.github.readAt, reason: "No connected machine to run gh on" };
      return;
    }
    const signal = deadline(outer, GITHUB_DEADLINE_MS);
    const since = windowStart(Date.now(), windowDays);
    const read: Pick<GithubFacts, "prs" | "issues" | "truncated"> & { viewer: string | null } = { prs: [], issues: [], truncated: [], viewer: null };
    for (const repo of repos) {
      let result;
      try {
        await pace(signal);
        result = await untilAborted(host.call("github_search", { repo, since }, { hostId, signal, timeoutMs: GITHUB_TIMEOUT_MS + 15_000 }), signal);
      } catch (error) {
        if (outer.aborted) throw error;
        return failed(signal.aborted ? "timed_out" : "failed", repo, String(error));
      }
      if (result.timedOut || result.code !== 0) return failed(classifyGhFailure(result), repo, `exit ${result.code}: ${result.stderr.trim().slice(-500)}`);
      const parsed = parseGithubSearch(repo, since, result.stdout);
      if (!parsed.ok) return failed(parsed.failure, repo, parsed.detail);
      read.viewer = parsed.viewer;
      read.prs.push(...parsed.prs);
      read.issues.push(...parsed.issues);
      if (parsed.truncated) read.truncated.push(repo);
    }
    facts.github = { ...base, ...read, state: "ok", readAt: Date.now(), reason: null };
    await readPrDetails(outer, hostId);
  }

  /**
   * Detail for the open pull requests contributors made without a run on
   * this BB (NM-3732): head checks, receipts and screenshots, one gh read
   * each, after a good search. A failed read keeps the last good one and
   * says which of the four reasons it failed for; a rate limit or a signed
   * out gh ends the round. Handlers only read what this stores.
   */
  async function readPrDetails(outer: AbortSignal, hostId: string): Promise<void> {
    const known = new Set(facts.github.prs.map((pr) => pr.url));
    for (const url of facts.prDetails.keys()) if (!known.has(url)) facts.prDetails.delete(url);
    const owners = (await ownerNow()).logins;
    const candidates = detailCandidates(facts.github.prs, { owners, runOfPr: built === null ? new Map() : prRuns(built.index), limit: DETAIL_PRS_MAX });
    const signal = deadline(outer, GITHUB_DEADLINE_MS);
    for (const pr of candidates) {
      const failed = (failure: GithubFailure, detail: string): GithubFailure => {
        logOnce("GitHub detail read for Contributors failed", `${pr.repo}#${pr.number}: ${failure}: ${detail}`);
        const previous = facts.prDetails.get(pr.url);
        facts.prDetails.set(pr.url, { readAt: previous?.readAt ?? null, detail: previous?.detail ?? null, failure });
        return failure;
      };
      let failure: GithubFailure | null = null;
      try {
        await pace(signal);
        const result = await untilAborted(host.call("github_pr_detail", { repo: pr.repo, number: pr.number }, { hostId, signal, timeoutMs: GITHUB_TIMEOUT_MS + 15_000 }), signal);
        if (result.timedOut || result.code !== 0) {
          failure = failed(classifyGhFailure(result), `exit ${result.code}: ${result.stderr.trim().slice(-500)}`);
        } else {
          const parsed = parseGithubDetail(result.stdout);
          if (parsed.ok) facts.prDetails.set(pr.url, { readAt: Date.now(), detail: parsed.read, failure: null });
          else failure = failed(parsed.failure, parsed.detail);
        }
      } catch (error) {
        if (outer.aborted) throw error;
        failure = failed(signal.aborted ? "timed_out" : "failed", String(error));
      }
      if (failure === "rate_limited" || failure === "not_signed_in" || signal.aborted) break;
    }
  }

  /** Contributors as the background reads left them: a join of stored facts, never a read. */
  async function contributorsNow() {
    return buildContributors({
      now: Date.now(),
      github: facts.github,
      discord: facts.discord,
      runs: built?.runs ?? [],
      runOfPr: built === null ? new Map() : prRuns(built.index),
      rootOf: built?.index.membership.rootOf ?? new Map(),
      openPrLimit: (await settings.get()).openPrLimit,
      owner: await ownerNow(),
      readAt: facts.contributorsReadAt,
    });
  }

  /** Whose work Contributors leaves out: the owner setting, else gh's signed-in account. */
  async function ownerNow(): Promise<{ logins: string[]; from: "setting" | "gh" | "unknown" }> {
    const parsed = parseGithubLogins((await settings.get()).ownerGithubLogins);
    if (parsed.ok && parsed.logins.length > 0) return { logins: parsed.logins, from: "setting" };
    return facts.github.viewer === null ? { logins: [], from: "unknown" } : { logins: [facts.github.viewer], from: "gh" };
  }

  // ---------- the contributors loop: never part of the index pass ----------

  const contributorsWake = wakeable();
  let contributorsDue = false;
  /** One round: Discord, then GitHub, then a rebuild when what the index takes from them moved. */
  async function contributorsRound(signal: AbortSignal): Promise<void> {
    const before = JSON.stringify([[...facts.requesters], facts.requestersKnown, facts.github.prs.map((pr) => [pr.url, pr.endedAt])]);
    await readDiscord(signal);
    await readGithub(signal);
    const after = JSON.stringify([[...facts.requesters], facts.requestersKnown, facts.github.prs.map((pr) => [pr.url, pr.endedAt])]);
    if (after !== before) await rebuild(signal);
    facts.contributorsReadAt = Date.now();
    changed();
  }
  async function contributorsLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (!contributorsDue) await contributorsWake.wait(CONTRIBUTORS_IDLE_MS, signal);
      if (signal.aborted) return;
      // The first round waits for an index pass: requesters name its runs, and default repositories come from its pull requests.
      if (facts.indexedAt === null) continue;
      contributorsDue = false;
      try {
        await contributorsRound(signal);
      } catch (error) {
        if (signal.aborted) return;
        bb.log.warn(`contributors read failed: ${String(error)}`);
      }
    }
  }

  // ---------- closing replies ----------

  /** Reads one turn's closing reply (or that it has none) and stores it. */
  async function readReply(threadId: string, turn: MissingReply, signal: AbortSignal): Promise<void> {
    await pace(signal);
    const items = (await bb.sdk.threads.events.list({
      threadId,
      beforeSeq: String(turn.endSeq),
      types: ["item/completed"],
      order: "desc",
      limit: String(REPLY_SCAN),
      signal,
    })) as RawEvent[];
    const reply = closingReply(items, turn.startSeq);
    store.putReply(threadId, turn.endSeq, reply ?? { at: 0, text: null });
  }
  /** Recent finished turns with no stored reply, newest first, across the threads touched lately. */
  function unreadRecentReplies(now: number): { threadId: string; turn: MissingReply }[] {
    const result: { threadId: string; turn: MissingReply; endedAt: number }[] = [];
    for (const [threadId, entry] of activities) {
      const recent = entry.activity.turns.filter((turn) => turn.endSeq !== null && turn.endedAt !== null && now - turn.endedAt < HOT_MS);
      if (recent.length === 0) continue;
      const stored = store.replies(threadId);
      for (const turn of recent) {
        if (!stored.has(turn.endSeq!)) result.push({ threadId, turn: { startSeq: turn.startSeq, endSeq: turn.endSeq! }, endedAt: turn.endedAt! });
      }
    }
    return result.sort((left, right) => right.endedAt - left.endedAt);
  }
  async function readRecentReplies(signal: AbortSignal): Promise<void> {
    const failures: string[] = [];
    let read = 0;
    for (const { threadId, turn } of unreadRecentReplies(Date.now()).slice(0, REPLIES_PER_PASS)) {
      try {
        await readReply(threadId, turn, signal);
        read += 1;
      } catch (error) {
        if (signal.aborted) throw error;
        failures.push(`${threadId}: ${String(error)}`);
      }
    }
    if (failures.length > 0) bb.log.warn(`closing replies: ${failures.length} could not be read; first: ${failures[0]!.slice(0, 300)}`);
    if (read > 0) changed();
  }

  // ---------- the pass ----------

  /** One index pass. Returns the backlog: threads whose events are not read up to date yet. */
  async function pass(signal: AbortSignal): Promise<number> {
    const now = Date.now();
    const cutoff = now - (await settings.get()).windowDays * DAY_MS;
    await source("Thread and machine names", signal, readNames);
    await readRunningPlugins(signal);
    let threads: ThreadFacts[] = [];
    let listed = false;
    await source("BB threads", signal, async () => {
      threads = [...(await listThreads(false, signal)), ...(await listThreads(true, signal))].filter((thread) => thread.updatedAt >= cutoff || thread.archivedAt === null);
      store.upsertThreads(threads);
      facts.listed = new Set(threads.map((thread) => thread.id));
      listed = true;
    });
    // A failed listing keeps the last index: reading the companions for no
    // threads would drop what they knew. A BB with no threads still gets its
    // tasks read and an index published, so the check-ins fill in.
    if (!listed) return 0;
    await companion("Bots (desks)", signal, () => readDesks(signal));

    // Newest first, so the runs at the top of the list fill in first.
    const cursors = store.cursors();
    const toRead = threads.filter((thread) => needsRead(thread, cursors)).sort((left, right) => right.updatedAt - left.updatedAt);
    let backlog = toRead.length;
    facts.pendingThreads = backlog;
    let budget = tuning.eventPagesPerPass;
    let sinceRebuild = 0;
    const failures: string[] = [];
    for (const thread of toRead) {
      if (budget <= 0) break;
      signal.throwIfAborted();
      try {
        const read = await readEvents(thread, budget, signal);
        budget -= read.pages;
        if (read.caughtUp) backlog -= 1;
      } catch (error) {
        if (signal.aborted) throw error;
        // Retried next pass from the same cursor; it does not hold the backlog open.
        budget -= 1;
        backlog -= 1;
        failures.push(`${thread.id}: ${String(error)}`);
      }
      facts.pendingThreads = backlog;
      if ((sinceRebuild += 1) >= 25) {
        sinceRebuild = 0;
        await rebuild(signal);
      }
    }
    if (failures.length > 0) {
      facts.unavailable.set("Thread events", `${failures.length} threads could not be read; first: ${failures[0]}`);
      bb.log.warn(`thread events: ${failures.length} threads could not be read; first: ${failures.slice(0, 3).join(" | ").slice(0, 600)}`);
    } else facts.unavailable.delete("Thread events");
    await source("Latest thread events", signal, () => readLatestEvents(threads, signal));

    const hot = threads.filter((thread) => now - thread.updatedAt < HOT_MS);
    await companion("Trail", signal, async () => {
      facts.trail = await readTrail(hot.map((thread) => thread.id), signal);
    });
    await companion("Pull requests", signal, () => readPrs(threads, now, signal));
    await companion("Branch commits", signal, () => readCommits(signal));
    await rebuild(signal); // Comment candidates depend on this pass's thread activity.
    await companion("Tasks", signal, () => readTaskFacts(signal, [...new Set(hot.map((thread) => taskKeyIn(thread.title)).filter((key): key is string => key !== null))]));
    facts.pendingThreads = backlog;
    await rebuild(signal);
    if (built !== null) {
      const at = built.index.snapshot.now;
      for (const [id, ending] of facts.observedEndings) if (at - ending.at >= DAY_MS) facts.observedEndings.delete(id);
      for (const run of built.runs) {
        if ((run.outcome === "ended" || run.outcome === "abandoned") && run.endedAt !== null &&
            run.endedAt <= at && at - run.endedAt < DAY_MS && run.endedAt >= (facts.observedEndings.get(run.rootId)?.at ?? 0)) {
          facts.observedEndings.set(run.rootId, { kind: run.outcome, at: run.endedAt });
        }
      }
    }
    // Wake gates are read against the index just built, for the tasks it shows as stalling.
    await companion("Automations", signal, () => readGates(signal));
    if (built !== null) built = { ...built, checkIns: buildCheckIns(built.index, built.runs, taskFacts()) };
    await source("Closing replies", signal, () => readRecentReplies(signal));
    facts.indexedAt = Date.now();
    changed();
    // Contributors read on their own loop; the pass never waits for GitHub or Discord.
    contributorsDue = true;
    contributorsWake.wake();
    return backlog;
  }

  // ---------- run page extras: read in the service for the pages people open ----------

  type PageExtras = { at: number; decisions: DecisionTask[]; screenshots: Screenshot[]; unavailable: string[] };
  const pageExtras = new Map<string, PageExtras>();
  const wantedPages = new Set<string>();
  const pageWake = wakeable();
  /** A handler asks for a run page's extras; the service reads them and signals the page. */
  function wantPage(rootId: string): void {
    wantedPages.delete(rootId);
    wantedPages.add(rootId);
    while (wantedPages.size > PAGE_QUEUE_MAX) wantedPages.delete(wantedPages.values().next().value!);
    pageWake.wake();
  }
  async function decisionHistory(signal: AbortSignal, keys: readonly string[]): Promise<DecisionTask[]> {
    const projects = await trackers(signal);
    const result: DecisionTask[] = [];
    for (const key of keys) {
      const parent = await taskByKey(signal, key);
      const project = projects.find((entry) => key.startsWith(`${entry.prefix}-`));
      const decisionLabel = project === undefined ? undefined : labelId(project.labels, "decision");
      if (parent === null || project === undefined || decisionLabel === undefined) continue;
      for (const task of await listTasks(signal, { projectId: project.id, parentTaskId: parent.id, labelIds: [decisionLabel] })) {
        const closed = task.status === "done" || task.status === "canceled";
        result.push({ key: task.key, title: task.title, createdAt: Date.parse(task.createdAt), closedAt: closed ? Date.parse(task.updatedAt) : null });
      }
    }
    return result;
  }
  async function screenshots(signal: AbortSignal, keys: readonly string[]): Promise<Screenshot[]> {
    const shots: Screenshot[] = [];
    for (const key of keys) {
      const task = await taskByKey(signal, key);
      if (task === null) continue;
      for (const filter of [{ taskId: task.id }, { commentsOfTaskId: task.id }]) {
        const { attachments } = await tasksCall(signal, "listAttachments", filter, z.object({ attachments: z.array(attachmentSchema) }));
        for (const attachment of attachments) {
          if (!attachment.isImage || !RASTER.has(attachment.mime.toLowerCase())) continue;
          shots.push({
            id: attachment.id,
            fileName: attachment.fileName,
            url: `/api/v1/plugins/tasks/http/attachments/download?attachmentId=${encodeURIComponent(attachment.id)}`,
            taskKey: key,
            createdAt: Date.parse(attachment.createdAt),
          });
        }
      }
    }
    return shots.sort((left, right) => right.createdAt - left.createdAt).slice(0, PAGE_MAX_SCREENSHOTS);
  }
  async function readPage(rootId: string, signal: AbortSignal): Promise<void> {
    const scope = built === null ? null : pageScope(built.index, rootId, { threads: PAGE_TRAIL_THREADS, keys: PAGE_TASK_KEYS });
    if (scope === null) return;
    const unavailable: string[] = [];
    const guard = async <T>(name: string | null, pluginId: string, work: () => Promise<T>, fallback: T): Promise<T> => {
      if (!isRunning(pluginId)) return fallback;
      try {
        return await work();
      } catch (error) {
        if (signal.aborted) throw error;
        if (name !== null) unavailable.push(name);
        return fallback;
      }
    };
    const trail = await guard("Trail", "trail", () => readTrail(scope.threadIds, signal), new Map<string, TrailFacts>());
    const at = Date.now();
    for (const [id, view] of trail) facts.pageTrail.set(id, { at, trail: view });
    const decisions = await guard("Tasks", "tasks", () => decisionHistory(signal, scope.keys), []);
    const shots = await guard(null, "tasks", () => screenshots(signal, scope.keys), []);
    pageExtras.delete(rootId);
    pageExtras.set(rootId, { at: Date.now(), decisions, screenshots: shots, unavailable });
    while (pageExtras.size > PAGE_EXTRAS_MAX) pageExtras.delete(pageExtras.keys().next().value!);
    await rebuild(signal);
  }
  /** The turns a page shows without their closing reply, by thread; the service reads them first. */
  const wantedReplies = new Map<string, MissingReply[]>();
  /** A reply that failed to read is not asked for again for a while, so a broken thread cannot loop. */
  const replyFailedAt = new Map<string, number>();
  const replyKey = (threadId: string, turn: MissingReply) => `${threadId}@${turn.endSeq}`;
  function wantReplies(threadId: string, turns: MissingReply[]): void {
    wantedReplies.delete(threadId);
    wantedReplies.set(threadId, turns);
    while (wantedReplies.size > REPLY_QUEUE_MAX) wantedReplies.delete(wantedReplies.keys().next().value!);
    pageWake.wake();
  }
  async function readWantedReplies(threadId: string, turns: MissingReply[], signal: AbortSignal): Promise<void> {
    const stored = store.replies(threadId);
    for (const turn of turns) {
      if (stored.has(turn.endSeq)) continue;
      try {
        await readReply(threadId, turn, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        bb.log.warn(`closing reply ${replyKey(threadId, turn)} failed: ${String(error).slice(0, 300)}`);
        replyFailedAt.set(replyKey(threadId, turn), Date.now());
        while (replyFailedAt.size > 500) replyFailedAt.delete(replyFailedAt.keys().next().value!);
        break;
      }
    }
    changed();
  }
  async function pageLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const replies = wantedReplies.entries().next();
      if (!replies.done) {
        wantedReplies.delete(replies.value[0]);
        await readWantedReplies(replies.value[0], replies.value[1], signal).catch((error: unknown) => {
          if (!signal.aborted) bb.log.warn(`closing replies for ${replies.value[0]} failed: ${String(error)}`);
        });
        continue;
      }
      const next = wantedPages.values().next();
      if (next.done) {
        await pageWake.wait(PAGE_IDLE_MS, signal);
        continue;
      }
      wantedPages.delete(next.value);
      try {
        await readPage(next.value, signal);
      } catch (error) {
        if (signal.aborted) return;
        bb.log.warn(`run page extras for ${next.value} failed: ${String(error)}`);
      }
    }
  }

  // ---------- the background service: every read and every rebuild happens here ----------

  const indexWake = wakeable();
  let soon = false;
  const requestPass = () => {
    soon = true;
    indexWake.wake();
  };
  async function indexLoop(signal: AbortSignal): Promise<void> {
    // The store already holds what earlier runs read, so pages fill in before the first pass.
    try {
      await rebuild(signal);
    } catch (error) {
      if (signal.aborted) return;
      bb.log.warn(`index rebuild failed: ${String(error)}`);
    }
    while (!signal.aborted) {
      soon = false;
      let backlog = 0;
      try {
        backlog = await pass(signal);
      } catch (error) {
        if (signal.aborted) return;
        bb.log.warn(`index pass failed: ${String(error)}`);
      }
      const endedAt = Date.now();
      // A backlog, or a thread event during the pass, brings the next pass
      // forward; passes still start at least minPassGapMs apart. While a
      // thread works, the index is rebuilt every TICK_MS so its clocks move.
      let due = endedAt + (backlog > 0 || soon ? tuning.minPassGapMs : tuning.passIntervalMs);
      while (!signal.aborted && Date.now() < due) {
        await indexWake.wait(Math.min(due - Date.now(), TICK_MS), signal);
        if (signal.aborted) return;
        if (soon) due = Math.min(due, Math.max(endedAt + tuning.minPassGapMs, Date.now() + 5_000));
        else if (built?.index.snapshot.threads.some(isWorking)) {
          try {
            await rebuild(signal);
          } catch (error) {
            if (signal.aborted) return;
            bb.log.warn(`index rebuild failed: ${String(error)}`);
          }
        }
      }
    }
  }
  bb.background.service("indexer", {
    async start(signal) {
      await Promise.all([indexLoop(signal), pageLoop(signal), contributorsLoop(signal)]);
    },
  });
  for (const event of ["thread.created", "thread.idle", "thread.active", "thread.failed", "thread.archived"] as const) {
    bb.events.on(event, () => requestPass());
  }

  // ---------- per-project commands ----------

  const running = new Set<string>();
  const runKey = (projectId: string, kind: CommandKind, rangeKey: string) => `${projectId}:${kind}:${rangeKey}`;
  /** The range a command runs for: the metrics command takes the Dashboard's, the others take none (""). */
  const rangeOf = (kind: CommandKind, requested: string | undefined): string => (kind === "metrics" ? (requested ?? DEFAULT_RANGE_KEY) : "");
  async function projectSources(projectId: string): Promise<{ hostId: string; path: string }[]> {
    const project = (await bb.sdk.projects.get({ projectId })) as { sources?: { hostId?: string; path?: string | null }[] };
    return (project.sources ?? [])
      .filter((entry): entry is { hostId: string; path: string } => typeof entry.hostId === "string" && typeof entry.path === "string" && entry.path.trim() !== "")
      .map((entry) => ({ hostId: entry.hostId, path: entry.path.trim() }));
  }

  /** What the index knows of a project's runs for the scorers: each run's summary and its receipts. */
  function scoredRuns(projectId: string): ScoredRun[] {
    if (built === null) return [];
    const { index, runs } = built;
    return runs
      .filter((run) => run.projectId === projectId && run.workItems === null)
      .map((run) => {
        const members = index.membership.members.get(run.rootId) ?? index.itemMembers.get(run.rootId) ?? [run.rootId];
        const environments = members.map((id) => index.byId.get(id)?.environmentId ?? null).filter((id): id is string => id !== null);
        return {
          rootId: run.rootId,
          projectId: run.projectId,
          title: run.title,
          outcome: run.outcome,
          endedAt: run.endedAt,
          reviewRounds: run.reviewRounds,
          pr: run.pr === null ? null : { number: run.pr.number, title: run.pr.title },
          workItems: run.workItems,
          verification: store.verificationRows(members, environments),
        };
      });
  }

  /**
   * A metrics report with the sections this plugin can read itself, when the
   * command printed neither: spending from the plugin's store, which only the
   * BB server host's worker can read, and the scorers from the run index.
   * Both cover the report's own window, so every figure on the page agrees.
   */
  async function withOwnSections(stdout: string, projectId: string, hostId: string): Promise<string> {
    const parsed = parseMetrics(stdout);
    if (!parsed.ok) return stdout;
    const since = Date.parse(parsed.metrics.window.since);
    const until = Date.parse(parsed.metrics.window.until);
    if (!(Number.isFinite(since) && Number.isFinite(until) && since < until)) return stdout;
    const doc = JSON.parse(stdout) as Record<string, unknown>;
    const coverage = { ...(typeof doc.coverage === "object" && doc.coverage !== null ? (doc.coverage as Record<string, unknown>) : {}) };
    const notes = Array.isArray(doc.coverageNotes) ? [...(doc.coverageNotes as unknown[])] : [];
    let changed = false;
    // Spending and the scorers both read the run index, which keeps the last `windowDays` days (an hour's slack
    // covers the command's own run time). A range that starts before that would read as complete on part of
    // its days, so both say unavailable, and why, instead.
    const kept = (await settings.get()).windowDays;
    const beyondIndex = since < Date.now() - kept * DAY_MS - HOUR_MS;
    const beyondNote = `Factory keeps ${kept} days of runs (Days of runs to index), so it cannot cover a range that starts earlier. Pick a range inside the last ${kept} days.`;
    if (!("spending" in doc)) {
      if (beyondIndex) {
        coverage.spending = "unavailable";
        notes.push(`spending: ${beyondNote}`);
        changed = true;
      } else {
        const mergedPrs = parsed.metrics.coverage.pullRequests === "complete" ? parsed.metrics.totals.prsMerged : null;
        try {
          const answer = await host.call(
            "spending",
            { projectId, since: new Date(since).toISOString(), until: new Date(until).toISOString(), mergedPrs },
            { hostId, timeoutMs: COMMAND_TIMEOUT_MS + 15_000 },
          );
          if (answer.local) {
            changed = true;
            if (answer.spending !== null) {
              doc.spending = JSON.parse(answer.spending);
              coverage.spending = "complete";
            } else {
              // What the read printed can name paths on that machine: the log keeps it, the page says where to look.
              bb.log.warn(`spending read on ${hostId} failed: ${answer.error ?? "no error given"}`);
              coverage.spending = "unavailable";
              notes.push(`spending: the plugin's store could not be read on ${facts.hostNames.get(hostId) ?? hostId}; the plugin log has the error.`);
            }
          }
        } catch (error) {
          if (!disposed) bb.log.warn(`spending read on ${hostId} failed: ${String(error)}`);
        }
      }
    }
    if (!("scorers" in doc) && built !== null) {
      if (beyondIndex) {
        coverage.scorers = "unavailable";
        notes.push(`scorers: ${beyondNote}`);
      } else {
        doc.scorers = scorersFromRuns(scoredRuns(projectId), { projectId, since, until });
        coverage.scorers = "complete";
      }
      changed = true;
    }
    return changed ? JSON.stringify({ ...doc, coverage, coverageNotes: notes }) : stdout;
  }

  async function runCommand(projectId: string, kind: CommandKind, rangeKey = rangeOf(kind, undefined)): Promise<void> {
    const key = runKey(projectId, kind, rangeKey);
    if (running.has(key)) return;
    running.add(key);
    try {
      const entry = (await projectCommands()).find((candidate) => candidate.project === projectId);
      const configured = entry?.[kind]?.trim();
      if (configured === undefined || configured === "") return;
      const range = rangeKey === "" ? null : parseRangeKey(rangeKey);
      const ranged = range !== null && takesRange(configured);
      // A command with its own fixed window runs only as the default range.
      if (range !== null && !ranged && rangeKey !== DEFAULT_RANGE_KEY) return;
      for (const { hostId, path } of await projectSources(projectId)) {
        const ranAt = Date.now();
        const command = ranged ? fillRange(configured, rangeBounds(range, ranAt)) : configured;
        try {
          const timeoutMs = COMMAND_TIMEOUTS[kind];
          const result = await host.call("run_command", { cwd: path, command, timeoutMs, projectId }, { hostId, timeoutMs: timeoutMs + 15_000 });
          const failure = result.timedOut
            ? "The command timed out."
            : result.truncated
              ? "The command printed more than 8 MB."
              : result.code !== 0
                ? `The command exited with ${result.code}: ${result.stderr.trim().split("\n").at(-1)?.slice(0, 300) ?? ""}`
                : null;
          if (disposed) return;
          if (kind === "verification") {
            if (failure === null) store.putVerificationRows(projectId, parseVerificationRows(result.stdout).rows);
            store.putCommandResult({ projectId, kind, rangeKey, hostId, ranAt, ok: failure === null, durationMs: result.durationMs, error: failure, output: null });
          } else {
            const report = failure === null ? REPORTS[kind](result.stdout) : null;
            const error = failure ?? (report !== null && !report.ok ? report.error : null);
            const printed = report !== null && report.ok ? report.output : null;
            const output = printed !== null && kind === "metrics" ? await withOwnSections(printed, projectId, hostId) : printed;
            if (disposed) return;
            store.putCommandResult({ projectId, kind, rangeKey, hostId, ranAt, ok: error === null, durationMs: result.durationMs, error, output });
          }
        } catch (error) {
          if (disposed) return;
          store.putCommandResult({ projectId, kind, rangeKey, hostId, ranAt, ok: false, durationMs: Date.now() - ranAt, error: String(error).slice(0, 300), output: null });
        }
      }
    } finally {
      running.delete(key);
      changed();
    }
  }
  async function runAll(kind: CommandKind): Promise<void> {
    for (const entry of await projectCommands()) await runCommand(entry.project, kind);
  }
  bb.background.schedule("verification-rows", "*/15 * * * *", () => runAll("verification"));
  // The hourly run keeps the default range current; another range runs when a page asks for it.
  bb.background.schedule("metrics", "0 * * * *", () => runAll("metrics"));
  // Half past, so factory:score's own metrics run never lands on the dashboard's.
  bb.background.schedule("engineering", "30 * * * *", () => runAll("engineering"));
  bb.background.schedule("prune", "30 4 * * *", async () => {
    store.prune(Date.now() - ((await settings.get()).windowDays + 1) * DAY_MS, DEFAULT_RANGE_KEY);
    requestPass();
  });

  /**
   * A report command's view for its page: the dashboard's metrics for a date
   * range, or Engineering's factory score. A metrics command with its own
   * fixed window shows that window's result whatever range is asked for, and
   * says so; one that takes a range starts its run when that range has no
   * result or only one more than an hour old.
   */
  async function commandView(kind: ReportKind, requested: string | null, range?: string): Promise<CommandView> {
    const commands = await projectCommands();
    const projects = (await bb.sdk.projects.list()).map((project) => ({
      id: project.id,
      name: project.name,
      configured: commands.some((entry) => entry.project === project.id && (entry[kind] ?? "").trim() !== ""),
    }));
    const projectId = requested ?? projects.find((project) => project.configured)?.id ?? projects[0]?.id ?? null;
    const rangeKey = rangeOf(kind, range);
    const shownRange = kind === "metrics" ? rangeKey : null;
    if (projectId === null) return { projects, projectId: null, command: null, hosts: [], refreshing: false, range: shownRange, rangeApplies: false };
    const command = commands.find((entry) => entry.project === projectId)?.[kind]?.trim() || null;
    const rangeApplies = kind === "metrics" && command !== null && takesRange(command);
    const shownKey = kind === "metrics" && !rangeApplies ? DEFAULT_RANGE_KEY : rangeKey;
    const sources = await projectSources(projectId).catch(() => []);
    // The results and whether a run is going are read together, after the last await, so a run that lands in between is never lost.
    const stored = store.commandResults(projectId, kind, shownKey);
    // A range runs when it has no result, or when its newest is over an hour old; the old result stays on screen meanwhile.
    const newest = stored.reduce((at, result) => Math.max(at, result.ranAt), 0);
    const due = stored.length === 0 || Date.now() - newest > HOUR_MS;
    if (rangeApplies && due && !running.has(runKey(projectId, kind, shownKey))) {
      runCommand(projectId, kind, shownKey).catch((error: unknown) => {
        if (!disposed) bb.log.warn(`${kind} command for ${projectId} (${shownKey}) failed: ${String(error)}`);
      });
    }
    const refreshing = running.has(runKey(projectId, kind, shownKey));
    const results = new Map(stored.map((result) => [result.hostId, result]));
    const hosts: CommandState[] = sources.map(({ hostId }) => {
      const result = results.get(hostId);
      return {
        hostId,
        hostLabel: facts.hostNames.get(hostId) ?? hostId,
        ranAt: result?.ranAt ?? null,
        ok: result?.ok ?? false,
        durationMs: result?.durationMs ?? null,
        error: result?.error ?? null,
        output: result?.output ?? null,
      };
    });
    return { projects, projectId, command, hosts, refreshing, range: shownRange, rangeApplies };
  }
  /** Starts a report command and returns at once; the page refetches when it lands. */
  function refreshCommand(kind: ReportKind, projectId: string, range?: string): Promise<CommandView> {
    runCommand(projectId, kind, rangeOf(kind, range)).catch((error: unknown) => {
      if (!disposed) bb.log.warn(`${kind} command for ${projectId} failed: ${String(error)}`);
    });
    return commandView(kind, projectId, range);
  }

  // ---------- RPC: every handler reads what the service stored and returns ----------

  /** Times a handler; slow ones, and every run page, go to the plugin log. */
  async function timed<T>(name: string, label: string, work: () => T | Promise<T>): Promise<T> {
    const startedAt = performance.now();
    try {
      return await work();
    } finally {
      const ms = Math.round(performance.now() - startedAt);
      if (ms >= SLOW_HANDLER_MS || name === "run_detail") bb.log.info(`rpc ${name}${label === "" ? "" : ` ${label}`}: ${ms} ms`);
    }
  }

  /**
   * One page of an agent's conversation, from the store alone: its latest
   * events before `before`, and the closing replies the service has read. Turns
   * whose reply is not read yet go to the service, and the page refetches.
   */
  function conversationOf(index: Index, threadId: string, before: number | null): Conversation {
    const thread = index.byId.get(threadId);
    const { events, more } = store.latestEvents(threadId, before, EVENT_WINDOW);
    const { conversation, missing } = conversationPage(threadId, events, store.replies(threadId), {
      parentId: thread?.parentId ?? null,
      titleOf: (id) => index.byId.get(id)?.title ?? null,
      working: thread !== undefined && isWorking(thread),
      before,
      moreBefore: more,
    });
    const now = Date.now();
    const wanted = missing.filter((turn) => now - (replyFailedAt.get(replyKey(threadId, turn)) ?? 0) > PAGE_EXTRAS_TTL_MS);
    if (wanted.length > 0) wantReplies(threadId, wanted);
    return conversation;
  }

  bb.rpc.register(rpcContract, {
    runs_list: () =>
      timed("runs_list", "", () => ({
        now: built?.index.snapshot.now ?? Date.now(),
        runs: built?.runs ?? [],
        sources: {
          indexedAt: facts.indexedAt,
          threads: built?.index.snapshot.threads.length ?? 0,
          pendingThreads: facts.pendingThreads,
          unavailable: [...facts.unavailable.keys()],
        },
        checkIns: built?.checkIns ?? NO_CHECK_INS,
      })),
    run_detail: ({ rootId, until, threadId, before }) =>
      timed("run_detail", rootId, () => {
        if (built === null) throw new Error("Factory is still loading its index. This page fills in when it is ready.");
        const { index } = built;
        const members = index.membership.members.get(rootId) ?? index.itemMembers.get(rootId);
        if (members === undefined) return null;
        const extras = pageExtras.get(rootId);
        if (extras === undefined || Date.now() - extras.at > PAGE_EXTRAS_TTL_MS) wantPage(rootId);
        const selected = threadId ?? rootId;
        const detail = runDetail(
          index,
          rootId,
          {
            verification: store.verificationRows(
              members,
              members.map((id) => index.byId.get(id)?.environmentId ?? null).filter((id): id is string => id !== null),
            ),
            decisions: extras?.decisions ?? [],
            screenshots: extras?.screenshots ?? [],
            unavailable: [...new Set([...facts.unavailable.keys(), ...(extras?.unavailable ?? [])])],
            tasksPending: extras === undefined,
          },
          { until: until ?? null, threadId: threadId ?? null },
        );
        if (detail === null) return null;
        return { ...detail, conversation: members.includes(selected) ? conversationOf(index, selected, before ?? null) : null };
      }),
    // Joins what the background reads stored; it reads nothing itself.
    contributors_list: () => timed("contributors_list", "", contributorsNow),
    // One pull request from the same join and the stored detail; no GitHub call.
    contributor_pr: ({ personId, repo, number }) =>
      timed("contributor_pr", "", async () => buildContributorPr({ now: Date.now(), contributors: await contributorsNow(), details: facts.prDetails, personId, repo, number })),
    // Per-person counts from the same run list and GitHub read; no call out.
    workload_get: ({ people }) =>
      timed("workload_get", "", async () =>
        buildWorkload({
          now: Date.now(),
          people,
          runs: built?.runs ?? null,
          requestersKnown: facts.requestersKnown,
          github: facts.github,
          ownerLogins: (await ownerNow()).logins,
          unavailable: [...facts.unavailable.keys()],
        }),
      ),
    dashboard_get: ({ projectId, range }) => timed("dashboard_get", "", () => commandView("metrics", projectId, range)),
    dashboard_refresh: ({ projectId, range }) => timed("dashboard_refresh", "", () => refreshCommand("metrics", projectId, range)),
    // The factory score report as factory:score scored it; nothing here computes a score.
    engineering_get: ({ projectId }) => timed("engineering_get", "", () => commandView("engineering", projectId)),
    engineering_refresh: ({ projectId }) => timed("engineering_refresh", "", () => refreshCommand("engineering", projectId)),
  });
}

/** A sleep that `wake` cuts short; an abort ends it too. It never rejects. */
function wakeable() {
  let wakeCurrent: (() => void) | null = null;
  return {
    wake: () => wakeCurrent?.(),
    wait(ms: number, signal: AbortSignal): Promise<void> {
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          wakeCurrent = null;
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
        wakeCurrent = done;
      });
    },
  };
}

const yieldToHandlers = () => new Promise<void>((resolve) => setImmediate(resolve));
