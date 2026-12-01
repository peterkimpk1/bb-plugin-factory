// Factory views: a read-only index of BB runs, for the Runs list, the run page
// and the dashboard.
//
// A background pass lists threads, appends each thread's new events past its
// sequence cursor, and gathers the facts that explain waits (desks, Trail
// gates, decision tasks, pull requests). Per-project commands, set in the
// plugin settings, supply verification rows and the metrics document. The
// plugin spawns no thread, sends no message, posts no review and merges
// nothing: every SDK and RPC call here reads.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { CHANGED_CHANNEL, rpcContract, type CommandState, type DashboardView, type PrRef } from "./src/contract";
import { INDEXED_EVENT_TYPES, deriveActivity, slimEvent, type RawEvent } from "./src/events";
import { hostContract } from "./src/host-contract";
import { parseMetrics } from "./src/metrics";
import type { ThreadActivity, ThreadFacts } from "./src/model";
import { isWorking, taskKeyIn, type Desk } from "./src/runs";
import { STORE_MIGRATIONS, createStore, type CommandKind } from "./src/store";
import { parseVerificationRows } from "./src/verification";
import { buildIndex, listRuns, runDetail, type Index, type OpenDecision, type TrailFacts } from "./src/view";
import type { DecisionTask, TrailStep } from "./src/waits";

export { rpcContract };

const projectCommandsSchema = z.array(
  z
    .object({
      project: z.string().regex(/^proj_[a-z0-9]+$/, "project must be a BB project id (proj_...)"),
      metrics: z.string().max(4000).optional(),
      verification: z.string().max(4000).optional(),
    })
    .strict(),
);
type ProjectCommands = z.infer<typeof projectCommandsSchema>;

const EVENT_PAGE = 100;
/** At most this many archived-thread pages per pass, so a huge archive cannot stretch a pass. */
const ARCHIVED_PAGES = 5;
/** Threads touched this recently get their Trail, labels and pull requests refreshed each pass. */
const HOT_MS = 3 * 24 * 60 * 60_000;
const LABEL_TTL_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const RASTER = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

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

/** Spaces calls at least `gapMs` apart, across every caller that shares it. */
export function createPacer(gapMs: number, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))): () => Promise<void> {
  let next = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gapMs;
    if (at > now) await sleep(at - now);
  };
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
const prResultSchema = z.record(
  z.string(),
  z.union([
    z.object({
      outcome: z.literal("available"),
      pullRequest: z.object({
        number: z.number(),
        title: z.string().catch(""),
        url: z.string(),
        state: z.enum(["draft", "open", "merged", "closed"]),
        inMergeQueue: z.boolean().nullish().catch(false),
      }),
    }),
    z.object({ outcome: z.string() }).passthrough(),
  ]),
);
const tasksProjectSchema = z.object({ id: z.string(), prefix: z.string() });
const taskSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.string(),
  parentTaskId: z.string().nullable().catch(null),
  createdAt: z.string(),
  updatedAt: z.string(),
  labelIds: z.array(z.string()).catch([]),
});
type Task = z.infer<typeof taskSchema>;
const attachmentSchema = z.object({ id: z.string(), fileName: z.string(), mime: z.string(), isImage: z.boolean(), createdAt: z.string() });
const OPEN_STATUSES = ["backlog", "todo", "in_progress", "in_review"];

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
        'A JSON list, one entry per BB project: {"project": "proj_…", "metrics": "<command>", "verification": "<command>"}. Each command runs in the project checkout on every machine that holds one. "metrics" prints the dashboard\'s metrics document (contract version 1) and runs hourly and on Refresh. "verification" prints one JSON line per verification command and runs every 15 minutes. Both run outside any sandbox with your permissions, so set only commands that read.',
      experimental_multiline: true,
      experimental_schema: z.string().refine((value) => {
        try {
          return projectCommandsSchema.safeParse(JSON.parse(value)).success;
        } catch {
          return false;
        }
      }, 'Use a JSON list such as [{"project": "proj_abc", "metrics": "npm run metrics:factory -- --since 7d --json"}]'),
      default: "[]",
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

  // ---------- what the last pass learned ----------

  const facts = {
    desks: new Map<string, Desk>(),
    trail: new Map<string, TrailFacts>(),
    openDecisions: [] as OpenDecision[],
    blockedKeys: new Set<string>(),
    prs: new Map<string, PrRef>(),
    taskLabels: new Map<string, { labels: string[]; at: number }>(),
    projectNames: new Map<string, string>(),
    hostNames: new Map<string, string>(),
    unavailable: new Map<string, string>(),
    indexedAt: null as number | null,
    pendingThreads: 0,
    /** The thread ids the last pass listed; a deleted thread drops out before the store prunes it. */
    listed: null as Set<string> | null,
  };
  let version = 0;
  const changed = () => {
    version += 1;
    bb.realtime.publish(CHANGED_CHANNEL, { version });
  };
  async function source(name: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
      facts.unavailable.delete(name);
    } catch (error) {
      facts.unavailable.set(name, String(error).slice(0, 300));
      bb.log.warn(`${name} unavailable: ${String(error)}`);
    }
  }

  // ---------- reads from BB and other plugins ----------

  const pace = createPacer(tuning.requestGapMs);
  const callPlugin = async <T>(pluginId: string, method: string, input: unknown, outputSchema: z.ZodType<T>) => {
    await pace();
    return bb.sdk.plugins.callRpc({ pluginId, method, input: input as never, outputSchema });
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
    };
  }
  async function listThreads(archived: boolean): Promise<ThreadFacts[]> {
    const all: ThreadFacts[] = [];
    for (let page = 0; page < (archived ? ARCHIVED_PAGES : Number.POSITIVE_INFINITY); page += 1) {
      await pace();
      const rows = await bb.sdk.threads.list({ archived, limit: 200, offset: page * 200 });
      all.push(...rows.map(toFacts));
      if (rows.length < 200) break;
    }
    return all;
  }
  /**
   * Reads one thread's new events, one page at a time, while `budget` allows.
   * Each page is saved with the cursor, so a thread cut off by the budget
   * resumes from there on the next pass. Returns the pages used and whether
   * the thread is caught up.
   */
  async function readEvents(thread: ThreadFacts, budget: number): Promise<{ pages: number; caughtUp: boolean }> {
    const cursor = store.cursor(thread.id);
    let lastSeq = cursor.lastSeq;
    let pages = 0;
    while (pages < budget) {
      await pace();
      const page = (await bb.sdk.threads.events.list({
        threadId: thread.id,
        afterSeq: String(lastSeq),
        types: INDEXED_EVENT_TYPES,
        order: "asc",
        limit: String(EVENT_PAGE),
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
  const needsRead = (thread: ThreadFacts) => isWorking(thread) || store.cursor(thread.id).readUpdatedAt < thread.updatedAt;

  async function readNames(): Promise<void> {
    const [projects, hosts] = await Promise.all([bb.sdk.projects.list(), bb.sdk.hosts.list()]);
    facts.projectNames = new Map(projects.map((project) => [project.id, project.name]));
    facts.hostNames = new Map(hosts.map((entry) => [entry.id, (entry as { name?: string }).name ?? entry.id]));
  }
  async function readDesks(): Promise<void> {
    const { bots } = await callPlugin("bots-sidebar", "bots_list", null, botsSchema);
    facts.desks = new Map(
      bots.filter((bot) => typeof bot.mainThreadId === "string").map((bot) => [bot.mainThreadId!, { threadId: bot.mainThreadId!, botName: bot.name }]),
    );
  }
  function trailFacts(view: { needsYou: boolean; steps: z.infer<typeof trailStepSchema>[] }): TrailFacts {
    const gate = view.steps.find((step) => step.gate && step.request !== null && step.endedAt === null);
    const steps: TrailStep[] = view.steps.map((step) => ({ title: step.title, gate: step.gate, startedAt: step.startedAt, endedAt: step.endedAt, request: step.request }));
    return { needsYou: view.needsYou, gateSummary: gate?.request?.summary ?? null, steps };
  }
  /** Trail views in batches of 20; a batch the Trail plugin cannot serve is read one thread at a time. */
  async function readTrail(threadIds: readonly string[]): Promise<Map<string, TrailFacts>> {
    const result = new Map<string, TrailFacts>();
    const take = (views: z.infer<typeof trailViewSchema>) => {
      for (const [id, view] of Object.entries(views)) if (view !== null) result.set(id, trailFacts(view));
    };
    for (let start = 0; start < threadIds.length; start += 20) {
      const keys = threadIds.slice(start, start + 20);
      try {
        take(await callPlugin("trail", "trail_view", { keys }, trailViewSchema));
      } catch {
        for (const key of keys) {
          try {
            take(await callPlugin("trail", "trail_view", { keys: [key] }, trailViewSchema));
          } catch {
            // One thread's trail failed to serialize in the Trail plugin; its gates stay unknown.
          }
        }
      }
    }
    return result;
  }
  async function readPrs(environmentIds: readonly string[]): Promise<void> {
    const next = new Map<string, PrRef>();
    for (let start = 0; start < environmentIds.length; start += 200) {
      const keys = environmentIds.slice(start, start + 200);
      const result = await callPlugin("bb--github-pr-status", "pullRequests", { keys }, prResultSchema);
      for (const [environmentId, entry] of Object.entries(result)) {
        if (!("pullRequest" in entry)) continue;
        const pr = entry.pullRequest as { number: number; title: string; url: string; state: PrRef["state"]; inMergeQueue?: boolean | null };
        next.set(environmentId, { number: pr.number, title: pr.title, url: pr.url, state: pr.state, inMergeQueue: pr.inMergeQueue === true });
      }
    }
    facts.prs = next;
  }

  // Tasks: projects and labels change rarely, so they are cached for a few minutes.
  const tasksCall = <T>(method: string, input: unknown, schema: z.ZodType<T>) => callPlugin("tasks", method, input, schema);
  let trackerCache: { at: number; projects: { id: string; prefix: string; labels: Map<string, string> }[] } | null = null;
  async function trackers() {
    if (trackerCache !== null && Date.now() - trackerCache.at < LABEL_TTL_MS) return trackerCache.projects;
    const { projects } = await tasksCall("listProjects", {}, z.object({ projects: z.array(tasksProjectSchema) }));
    const withLabels = await Promise.all(
      projects.map(async (project) => {
        const { labels } = await tasksCall("listLabels", { projectId: project.id }, z.object({ labels: z.array(z.object({ id: z.string(), name: z.string() })) }));
        return { ...project, labels: new Map(labels.map((label) => [label.id, label.name.toLowerCase()])) };
      }),
    );
    trackerCache = { at: Date.now(), projects: withLabels };
    return withLabels;
  }
  const labelId = (labels: Map<string, string>, name: string) => [...labels.entries()].find(([, label]) => label === name)?.[0];
  async function listTasks(input: Record<string, unknown>): Promise<Task[]> {
    const tasks: Task[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const result: { tasks: Task[]; nextCursor: string | null } = await tasksCall(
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
  const taskById = new Map<string, { key: string; at: number }>();
  async function keyOfTask(taskId: string): Promise<string | null> {
    const cached = taskById.get(taskId);
    if (cached !== undefined) return cached.key;
    const { task } = await tasksCall("getTask", { taskId }, z.object({ task: taskSchema.nullable() }));
    if (task !== null) taskById.set(taskId, { key: task.key, at: Date.now() });
    return task?.key ?? null;
  }
  async function readTaskFacts(hotKeys: readonly string[]): Promise<void> {
    const projects = await trackers();
    const decisions: OpenDecision[] = [];
    const blocked = new Set<string>();
    for (const project of projects) {
      const decisionLabel = labelId(project.labels, "decision");
      const blockedLabel = labelId(project.labels, "blocked");
      if (decisionLabel !== undefined) {
        for (const task of await listTasks({ projectId: project.id, labelIds: [decisionLabel], statuses: OPEN_STATUSES })) {
          decisions.push({ key: task.key, title: task.title, parentKey: task.parentTaskId === null ? null : await keyOfTask(task.parentTaskId) });
        }
      }
      if (blockedLabel !== undefined) {
        for (const task of await listTasks({ projectId: project.id, labelIds: [blockedLabel], statuses: OPEN_STATUSES })) blocked.add(task.key);
      }
    }
    facts.openDecisions = decisions;
    facts.blockedKeys = blocked;
    const now = Date.now();
    for (const key of hotKeys) {
      const cached = facts.taskLabels.get(key);
      if (cached !== undefined && now - cached.at < LABEL_TTL_MS) continue;
      const task = await taskByKey(key);
      const project = projects.find((entry) => key.startsWith(`${entry.prefix}-`));
      facts.taskLabels.set(key, { labels: task === null || project === undefined ? [] : task.labelIds.map((id) => project.labels.get(id) ?? "").filter(Boolean), at: now });
    }
  }
  async function taskByKey(key: string): Promise<Task | null> {
    const { task } = await tasksCall("getTaskByKey", { taskKey: key }, z.object({ task: taskSchema.nullable() }));
    return task;
  }

  // ---------- the pass ----------

  /** One index pass. Returns the backlog: threads whose events are not read up to date yet. */
  async function pass(signal: AbortSignal): Promise<number> {
    const now = Date.now();
    const cutoff = now - (await settings.get()).windowDays * DAY_MS;
    await source("Thread and machine names", readNames);
    let threads: ThreadFacts[] = [];
    await source("BB threads", async () => {
      threads = [...(await listThreads(false)), ...(await listThreads(true))].filter((thread) => thread.updatedAt >= cutoff || thread.archivedAt === null);
      store.upsertThreads(threads);
      facts.listed = new Set(threads.map((thread) => thread.id));
    });
    if (threads.length === 0) return 0;
    await source("Bots (desks)", readDesks);

    // Newest first, so the runs at the top of the list fill in first.
    const toRead = threads.filter(needsRead).sort((left, right) => right.updatedAt - left.updatedAt);
    let backlog = toRead.length;
    facts.pendingThreads = backlog;
    changed();
    let budget = tuning.eventPagesPerPass;
    const failures: string[] = [];
    for (const thread of toRead) {
      if (budget <= 0 || signal.aborted) break;
      try {
        const read = await readEvents(thread, budget);
        budget -= read.pages;
        if (read.caughtUp) backlog -= 1;
      } catch (error) {
        // Retried next pass from the same cursor; it does not hold the backlog open.
        budget -= 1;
        backlog -= 1;
        failures.push(`${thread.id}: ${String(error)}`);
      }
      facts.pendingThreads = backlog;
      if (backlog % 25 === 0) changed();
    }
    if (failures.length > 0) {
      facts.unavailable.set("Thread events", `${failures.length} threads could not be read; first: ${failures[0]}`);
      bb.log.warn(`thread events: ${failures.length} threads could not be read; first: ${failures.slice(0, 3).join(" | ").slice(0, 600)}`);
    } else facts.unavailable.delete("Thread events");

    const hot = threads.filter((thread) => now - thread.updatedAt < HOT_MS);
    await source("Trail", async () => {
      facts.trail = await readTrail(hot.map((thread) => thread.id));
    });
    await source("Pull requests", () => readPrs([...new Set(hot.map((thread) => thread.environmentId).filter((id): id is string => id !== null))]));
    await source("Tasks", () => readTaskFacts([...new Set(hot.map((thread) => taskKeyIn(thread.title)).filter((key): key is string => key !== null))]));
    facts.indexedAt = Date.now();
    facts.pendingThreads = backlog;
    changed();
    return backlog;
  }

  let wake: (() => void) | null = null;
  let soon = false;
  const requestPass = () => {
    soon = true;
    wake?.();
  };
  bb.background.service("indexer", {
    async start(signal) {
      while (!signal.aborted) {
        soon = false;
        const backlog = await pass(signal).catch((error: unknown) => {
          bb.log.warn(`index pass failed: ${String(error)}`);
          return 0;
        });
        if (signal.aborted) break;
        const endedAt = Date.now();
        // A backlog, or a thread event during the pass, brings the next pass
        // forward; passes still start at least minPassGapMs apart.
        const delay = backlog > 0 || soon ? tuning.minPassGapMs : tuning.passIntervalMs;
        await new Promise<void>((resolve) => {
          let timer = setTimeout(resolve, delay);
          wake = () => {
            wake = null;
            clearTimeout(timer);
            timer = setTimeout(resolve, Math.max(tuning.minPassGapMs - (Date.now() - endedAt), 5_000));
          };
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        wake = null;
      }
    },
  });
  for (const event of ["thread.created", "thread.idle", "thread.active", "thread.failed", "thread.archived"] as const) {
    bb.events.on(event, () => requestPass());
  }

  // ---------- the index, rebuilt when the store changes ----------

  let built: { version: number; at: number; index: Index } | null = null;
  function index(): Index {
    const now = Date.now();
    if (built !== null && built.version === version && now - built.at < 15_000) return built.index;
    const listed = facts.listed;
    const threads = store.threads().filter((thread) => listed === null || listed.has(thread.id));
    const events = store.events(threads.map((thread) => thread.id));
    const activities = new Map<string, ThreadActivity>();
    for (const thread of threads) activities.set(thread.id, deriveActivity(thread.id, events.get(thread.id) ?? [], !isWorking(thread)));
    const result = buildIndex({
      now,
      threads,
      activities,
      desks: facts.desks,
      projectNames: facts.projectNames,
      hostNames: facts.hostNames,
      trail: facts.trail,
      openDecisions: facts.openDecisions,
      blockedKeys: facts.blockedKeys,
      prs: facts.prs,
      taskLabels: new Map([...facts.taskLabels.entries()].map(([key, entry]) => [key, entry.labels])),
    });
    built = { version, at: now, index: result };
    return result;
  }

  // ---------- per-project commands ----------

  const running = new Set<string>();
  async function projectSources(projectId: string): Promise<{ hostId: string; path: string }[]> {
    const project = (await bb.sdk.projects.get({ projectId })) as { sources?: { hostId?: string; path?: string | null }[] };
    return (project.sources ?? [])
      .filter((entry): entry is { hostId: string; path: string } => typeof entry.hostId === "string" && typeof entry.path === "string" && entry.path.trim() !== "")
      .map((entry) => ({ hostId: entry.hostId, path: entry.path.trim() }));
  }
  async function runCommand(projectId: string, kind: CommandKind): Promise<void> {
    const entry = (await projectCommands()).find((candidate) => candidate.project === projectId);
    const command = entry?.[kind]?.trim();
    if (command === undefined || command === "") return;
    const key = `${projectId}:${kind}`;
    if (running.has(key)) return;
    running.add(key);
    try {
      for (const { hostId, path } of await projectSources(projectId)) {
        const ranAt = Date.now();
        try {
          const result = await host.call("run_command", { cwd: path, command, timeoutMs: COMMAND_TIMEOUT_MS }, { hostId, timeoutMs: COMMAND_TIMEOUT_MS + 15_000 });
          const failure = result.timedOut
            ? "The command timed out."
            : result.truncated
              ? "The command printed more than 8 MB."
              : result.code !== 0
                ? `The command exited with ${result.code}: ${result.stderr.trim().split("\n").at(-1)?.slice(0, 300) ?? ""}`
                : null;
          if (kind === "verification") {
            if (failure === null) store.putVerificationRows(projectId, parseVerificationRows(result.stdout).rows);
            store.putCommandResult({ projectId, kind, hostId, ranAt, ok: failure === null, durationMs: result.durationMs, error: failure, output: null });
          } else {
            const parsed = failure === null ? parseMetrics(result.stdout) : null;
            const error = failure ?? (parsed !== null && !parsed.ok ? parsed.error : null);
            store.putCommandResult({ projectId, kind, hostId, ranAt, ok: error === null, durationMs: result.durationMs, error, output: error === null ? result.stdout : null });
          }
        } catch (error) {
          store.putCommandResult({ projectId, kind, hostId, ranAt, ok: false, durationMs: Date.now() - ranAt, error: String(error).slice(0, 300), output: null });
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
  bb.background.schedule("metrics", "0 * * * *", () => runAll("metrics"));
  bb.background.schedule("prune", "30 4 * * *", async () => {
    store.prune(Date.now() - ((await settings.get()).windowDays + 1) * DAY_MS);
    changed();
  });

  async function dashboard(requested: string | null): Promise<DashboardView> {
    const commands = await projectCommands();
    const projects = (await bb.sdk.projects.list()).map((project) => ({
      id: project.id,
      name: project.name,
      configured: commands.some((entry) => entry.project === project.id && (entry.metrics ?? "").trim() !== ""),
    }));
    const projectId = requested ?? projects.find((project) => project.configured)?.id ?? projects[0]?.id ?? null;
    if (projectId === null) return { projects, projectId: null, command: null, hosts: [], refreshing: false };
    const command = commands.find((entry) => entry.project === projectId)?.metrics?.trim() || null;
    const results = new Map(store.commandResults(projectId, "metrics").map((result) => [result.hostId, result]));
    const sources = await projectSources(projectId).catch(() => []);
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
    return { projects, projectId, command, hosts, refreshing: running.has(`${projectId}:metrics`) };
  }

  // ---------- run page extras: decisions history and screenshots ----------

  async function decisionHistory(keys: readonly string[]): Promise<DecisionTask[]> {
    const projects = await trackers();
    const result: DecisionTask[] = [];
    for (const key of keys) {
      const parent = await taskByKey(key);
      const project = projects.find((entry) => key.startsWith(`${entry.prefix}-`));
      const decisionLabel = project === undefined ? undefined : labelId(project.labels, "decision");
      if (parent === null || project === undefined || decisionLabel === undefined) continue;
      for (const task of await listTasks({ projectId: project.id, parentTaskId: parent.id, labelIds: [decisionLabel] })) {
        const closed = task.status === "done" || task.status === "canceled";
        result.push({ key: task.key, title: task.title, createdAt: Date.parse(task.createdAt), closedAt: closed ? Date.parse(task.updatedAt) : null });
      }
    }
    return result;
  }
  async function screenshots(keys: readonly string[]) {
    const shots = [];
    for (const key of keys) {
      const task = await taskByKey(key);
      if (task === null) continue;
      const lists = await Promise.all([
        tasksCall("listAttachments", { taskId: task.id }, z.object({ attachments: z.array(attachmentSchema) })),
        tasksCall("listAttachments", { commentsOfTaskId: task.id }, z.object({ attachments: z.array(attachmentSchema) })),
      ]);
      for (const attachment of lists.flatMap((list) => list.attachments)) {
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
    return shots.sort((left, right) => right.createdAt - left.createdAt);
  }

  bb.rpc.register(rpcContract, {
    runs_list: () => {
      const current = index();
      return {
        now: current.snapshot.now,
        runs: listRuns(current),
        sources: {
          indexedAt: facts.indexedAt,
          threads: current.snapshot.threads.length,
          pendingThreads: facts.pendingThreads,
          unavailable: [...facts.unavailable.keys()],
        },
      };
    },
    run_detail: async ({ rootId }) => {
      const current = index();
      const members = current.membership.members.get(rootId);
      if (members === undefined) return null;
      const keys = [...new Set(members.map((id) => taskKeyIn(current.byId.get(id)?.title ?? "")).filter((key): key is string => key !== null))];
      const unavailable = [...facts.unavailable.keys()];
      const [trail, decisions, shots] = await Promise.all([
        readTrail(members).catch(() => {
          unavailable.push("Trail");
          return new Map<string, TrailFacts>();
        }),
        decisionHistory(keys).catch(() => {
          unavailable.push("Tasks");
          return [] as DecisionTask[];
        }),
        screenshots(keys).catch(() => []),
      ]);
      const fresh = buildIndex({ ...current.snapshot, trail: new Map([...current.snapshot.trail, ...trail]) });
      return runDetail(fresh, rootId, { verification: store.verificationRows(members), decisions, screenshots: shots, unavailable: [...new Set(unavailable)] });
    },
    dashboard_get: ({ projectId }) => dashboard(projectId),
    dashboard_refresh: async ({ projectId }) => {
      await runCommand(projectId, "metrics");
      return dashboard(projectId);
    },
  });
}
