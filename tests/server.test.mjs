// The real server.ts on the SDK's fake plugin host: an index pass, the RPC
// methods, the incremental event cursor, the metrics command, the
// read-only guarantee (every SDK and plugin call it makes is a read), and the
// limits that keep it safe on a live server: handlers only read what the
// service stored, a stop or reload ends the service within a second, and a
// standing coordinator's run page stays bounded.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";

const { createFactoryPlugin, createPacer, DEFAULT_TUNING } = await import("../server.ts");
const { PAGE_MAX_BLOCKS, PAGE_SPAN_MS } = await import("../src/view.ts");
const { mergeSpans } = await import("../src/timeline.ts");
const { parseEngineering } = await import("../src/engineering.ts");
const { COMMAND_TIMEOUT_MAX_MS } = await import("../src/host-contract.ts");
const FAST = { requestGapMs: 0, minPassGapMs: 60_000, passIntervalMs: 60_000 };

const HOUR = 60 * 60_000;
const MIN = 60_000;
const now = Date.now();
const at = (msAgo) => new Date(now - msAgo).toISOString();
const METRICS = readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8");
const ENGINEERING = readFileSync(new URL("../src/fixtures/engineering-v1.json", import.meta.url), "utf8");

/** The only SDK paths a read-only plugin may call. */
const SDK_READS = new Set(["threads.list", "threads.get", "threads.interactions.list", "threads.events.list", "projects.list", "projects.get", "hosts.list", "plugins.list", "plugins.callRpc"]);
/** The only other-plugin RPC methods it may call; all of them read. */
const PLUGIN_READS = new Set([
  "bots-sidebar.bots_list",
  "trail.trail_view",
  "bb--github-pr-status.pullRequests",
  "bb--git.status",
  "tasks.listProjects",
  "tasks.listLabels",
  "tasks.listTasks",
  "tasks.getTask",
  "tasks.getTaskByKey",
  "tasks.listAttachments",
  "tasks.listComments",
  "tasks.listTaskThreads",
  "automations.automations_list",
  "discord-notifications.contributors.threads",
  "discord-notifications.starts.authors",
]);

function bbThread(id, overrides = {}) {
  return {
    id,
    parentThreadId: null,
    projectId: "proj_npi",
    environmentId: `env_${id}`,
    providerId: "claude-code",
    title: id,
    titleFallback: null,
    status: "idle",
    createdAt: now - 3 * HOUR,
    updatedAt: now - 10 * MIN,
    archivedAt: null,
    originPluginId: null,
    environmentBranchName: null,
    environmentHostId: "host_mbp",
    hasPendingInteraction: false,
    ...overrides,
  };
}

const THREADS = [
  bbThread("thr_root000001", { title: "NM-3430: Build Factory views", hasPendingInteraction: true }),
  bbThread("thr_child00001", { parentThreadId: "thr_root000001", title: "Build the run index", status: "active", createdAt: now - 2 * HOUR }),
  bbThread("thr_review0001", { parentThreadId: "thr_root000001", title: "Review the NM-3430 diff", createdAt: now - HOUR }),
  bbThread("thr_desk000001", { title: "Chief" }),
  bbThread("thr_deskrun001", { parentThreadId: "thr_desk000001", title: "NM-3500: Fix the login copy", createdAt: now - 5 * HOUR }),
  bbThread("thr_failed0001", { title: "Try the deploy dry run", status: "error", createdAt: now - 6 * HOUR }),
];

let seq = 0;
const request = (msAgo, data = {}) => ({ seq: String(++seq), type: "client/turn/requested", createdAt: now - msAgo, data: { initiator: "user", source: "tell", input: [{ type: "text", text: "go" }], execution: { model: "claude-opus-5-5", reasoningLevel: "xhigh" }, ...data } });
const started = (msAgo) => ({ seq: String(++seq), type: "turn/started", createdAt: now - msAgo, data: {} });
const completed = (msAgo, status = "completed") => ({ seq: String(++seq), type: "turn/completed", createdAt: now - msAgo, data: { status } });
const question = (msAgo, id, status) => ({ seq: String(++seq), type: "system/interaction/lifecycle", createdAt: now - msAgo, data: { interaction: { id, status, payload: { kind: "user_question", questions: [{ prompt: "Publish as a public fork?" }] } } } });

const EVENTS = {
  thr_root000001: [request(3 * HOUR), started(3 * HOUR - MIN), completed(2 * HOUR), question(20 * MIN, "int_1", "pending")],
  thr_child00001: [request(2 * HOUR, { initiator: "agent" }), started(2 * HOUR - MIN)],
  thr_review0001: [request(HOUR, { initiator: "agent" }), started(HOUR - MIN), completed(40 * MIN)],
  thr_desk000001: [],
  thr_deskrun001: [request(5 * HOUR, { initiator: "agent" }), started(5 * HOUR - MIN), completed(4 * HOUR)],
  thr_failed0001: [request(6 * HOUR), started(6 * HOUR - MIN), completed(5 * HOUR, "failed")],
};

function eventsAfter(threadId, afterSeq, limit) {
  return (EVENTS[threadId] ?? []).filter((event) => Number(event.seq) > Number(afterSeq)).slice(0, Number(limit));
}

/** The root's first turn ends on a reply, after a working note and a subagent's report. */
const rootStart = Number(EVENTS.thr_root000001[1].seq);
const ITEMS = {
  thr_root000001: [
    { seq: String(rootStart + 0.25), type: "item/completed", createdAt: now - 2 * HOUR - 20 * MIN, data: { item: { type: "agentMessage", id: "i1", text: "Reading the indexer first." } } },
    { seq: String(rootStart + 0.5), type: "item/completed", createdAt: now - 2 * HOUR - 10 * MIN, data: { item: { type: "agentMessage", id: "i2", text: "Index rebuilt in 40 ms." }, parentToolCallId: "tool_1" } },
    { seq: String(rootStart + 0.75), type: "item/completed", createdAt: now - 2 * HOUR - MIN, data: { item: { type: "agentMessage", id: "i3", text: "The run index is built.\n\nDetails: 6 threads, 2 runs." } } },
  ],
};
/** `item/completed` events before `beforeSeq`, newest first, as the reply reads ask for them. */
function itemsBefore(threadId, beforeSeq, limit) {
  return (ITEMS[threadId] ?? []).filter((event) => Number(event.seq) < Number(beforeSeq)).sort((left, right) => Number(right.seq) - Number(left.seq)).slice(0, Number(limit));
}
/** The pass's own event reads, past a cursor; closing-reply reads look back from a turn's end instead. */
const eventReads = (harness) => harness.sdk.callsTo("threads.events.list").filter(([input]) => input.afterSeq !== undefined);
const replyReads = (harness) => harness.sdk.callsTo("threads.events.list").filter(([input]) => input.beforeSeq !== undefined);

const TASKS = [
  { id: "task_3430", key: "NM-3430", title: "Build Factory views", status: "in_progress", parentTaskId: null, createdAt: at(3 * HOUR), updatedAt: at(HOUR), labelIds: [] },
  { id: "task_3500", key: "NM-3500", title: "Fix the login copy", status: "in_progress", parentTaskId: null, createdAt: at(5 * HOUR), updatedAt: at(HOUR), labelIds: ["lbl_blocked"] },
];

/** Comments on the blocked task: an older `Blocked:` line, a newer one, and a comment that blocks nothing. */
const COMMENTS = [
  { taskId: "task_3500", body: "Blocked: waiting on the copy deck", createdAt: at(4 * HOUR) },
  { taskId: "task_3500", body: "**Blocked:** waiting on legal to approve the new copy\nThey answer on Fridays.", createdAt: at(2 * HOUR) },
  { taskId: "task_3500", body: "Picked this up again.", createdAt: at(HOUR) },
];

/** `tasks.listTasks` on a task list: every label asked for, and one of the statuses when given. */
function listedTasks(tasks, input) {
  return tasks.filter((task) => (input.labelIds ?? []).every((label) => task.labelIds.includes(label)) && (input.statuses === undefined || input.statuses.includes(task.status)));
}

const HEAD_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const EARLIER_SHA = "0f1e2d3c4b5a69788796a5b4c3d2e1f001234567";

function pluginRpc({ pluginId, method, input }) {
  const key = `${pluginId}.${method}`;
  switch (key) {
    case "bots-sidebar.bots_list":
      return { bots: [{ name: "Chief", mainThreadId: "thr_desk000001" }] };
    case "trail.trail_view":
      return Object.fromEntries(input.keys.map((id) => [id, null]));
    case "bb--github-pr-status.pullRequests":
      return Object.fromEntries(
        input.keys.map((id) =>
          id === "env_thr_root000001"
            ? [id, { outcome: "available", pullRequest: { number: 41, title: "Factory views", url: "https://github.com/example/factory/pull/41", state: "open", inMergeQueue: false } }]
            : [id, { outcome: "none" }],
        ),
      );
    case "bb--git.status":
      return Object.fromEntries(
        input.keys.map((id) =>
          id === "env_thr_root000001"
            ? [id, { outcome: "available", workspace: { checkout: { kind: "branch", branchName: "fv-41", headSha: HEAD_SHA }, mergeBase: { commits: [{ sha: HEAD_SHA }, { sha: EARLIER_SHA }] } } }]
            : [id, { outcome: "unavailable", failure: { code: "path_not_found", workspacePath: "/gone", message: "gone" } }],
        ),
      );
    case "tasks.listProjects":
      return { projects: [{ id: "tproj_nm", prefix: "NM" }] };
    case "tasks.listLabels":
      return { labels: [{ id: "lbl_decision", name: "decision" }, { id: "lbl_blocked", name: "blocked" }] };
    case "tasks.listTasks":
      return { tasks: listedTasks(TASKS, input), nextCursor: null };
    case "tasks.getTaskByKey":
      return { task: TASKS.find((task) => task.key === input.taskKey) ?? null };
    case "tasks.getTask":
      return { task: TASKS.find((task) => task.id === input.taskId) ?? null };
    case "tasks.listAttachments":
      return { attachments: [] };
    case "tasks.listComments":
      return { comments: COMMENTS.filter((comment) => comment.taskId === input.taskId) };
    case "tasks.listTaskThreads":
      return { taskThreads: [] };
    case "automations.automations_list":
      return [];
    default:
      throw new Error(`unexpected plugin RPC ${key}`);
  }
}

const DEFAULT_WORLD = { threads: THREADS, events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)) };

async function start(settings = {}, tuning = {}, world = DEFAULT_WORLD) {
  const hostCalls = [];
  const githubCalls = [];
  const fake = createFakePluginHost({
    pluginId: "factory-views",
    settings,
    sdk: {
      threads: {
        list: async ({ archived, limit, offset }) => (archived ? [] : world.threads.slice(offset ?? 0, (offset ?? 0) + (limit ?? 200))),
        get: async ({ threadId }) => {
          if (world.getThread) return world.getThread(threadId);
          return bbThread(threadId, { createdAt: now - 96 * HOUR, updatedAt: now - 96 * HOUR, deletedAt: null,
            archivedAt: threadId === "thr_gone000001" ? now - 96 * HOUR : null });
        },
        interactions: { list: async ({ threadId }) => world.interactions?.(threadId) ?? [] },
        events: { list: async (input) => world.events(input.threadId, input.afterSeq, input.limit, input) },
      },
      projects: {
        list: async () => [{ id: "proj_npi", name: "npi-manager" }],
        get: async () => ({ id: "proj_npi", name: "npi-manager", sources: world.projectSources ?? [{ hostId: "host_mbp", path: "/work/npi-manager" }] }),
      },
      hosts: { list: async () => world.hosts ?? [{ id: "host_mbp", name: "MacBook Pro" }] },
      plugins: {
        callRpc: async (input) => (world.pluginRpc ?? pluginRpc)(input),
        ...(world.plugins === undefined ? {} : { list: async () => ({ plugins: world.plugins }) }),
      },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "github_search") {
        githubCalls.push(call);
        return world.github?.(call) ?? { code: 1, stdout: "", stderr: "gh: not logged in to any hosts", durationMs: 40, timedOut: false };
      }
      if (call.method === "github_pr_detail") {
        githubCalls.push(call);
        return world.githubDetail?.(call) ?? { code: 1, stdout: "", stderr: "gh: not logged in to any hosts", durationMs: 40, timedOut: false };
      }
      hostCalls.push(call);
      return world.hostResult?.(call) ?? { code: 0, stdout: world.hostStdout ?? METRICS, stderr: "", durationMs: 1200, truncated: false, timedOut: false };
    },
  });
  await createFactoryPlugin({ ...FAST, ...tuning })(fake.bb);
  return { ...fake, hostCalls, githubCalls };
}

/** Polls `probe` until it returns something other than null or undefined. */
async function eventually(probe, { tries = 500, gapMs = 10 } = {}) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, gapMs));
  }
  throw new Error("timed out waiting");
}

/** One indexer pass: start the service, wait for the pass to land, stop it. */
async function indexOnce(harness) {
  const before = (await harness.callRpc("runs_list", null)).sources.indexedAt;
  const { controller, done } = harness.runService("indexer");
  for (let tries = 0; tries < 200; tries += 1) {
    const { sources } = await harness.callRpc("runs_list", null);
    if (sources.indexedAt !== null && sources.indexedAt !== before) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  controller.abort();
  await done;
}

function assertReadOnly(harness, hostCalls, githubCalls = []) {
  for (const call of harness.sdk.calls) {
    assert.ok(SDK_READS.has(call.path), `wrote through bb.sdk.${call.path}`);
    if (call.path === "plugins.callRpc") {
      const { pluginId, method } = call.args[0];
      assert.ok(PLUGIN_READS.has(`${pluginId}.${method}`), `called ${pluginId}.${method}`);
    }
  }
  assert.equal(harness.pendingInteractions.length, 0, "asked a question");
  for (const call of hostCalls) assert.ok(["run_command", "spending"].includes(call.method), call.method);
  for (const call of githubCalls) assert.ok(["github_search", "github_pr_detail"].includes(call.method), call.method);
}

test("an index pass groups threads into runs and explains where each stands", async () => {
  const { harness, hostCalls } = await start();
  await indexOnce(harness);
  const { runs, sources } = await harness.callRpc("runs_list", null);

  assert.deepEqual(sources.unavailable, []);
  assert.equal(sources.threads, 6);
  assert.deepEqual(runs.map((run) => run.rootId).sort(), ["thr_deskrun001", "thr_failed0001", "thr_root000001"]);

  const root = runs.find((run) => run.rootId === "thr_root000001");
  assert.equal(root.threadCount, 3);
  assert.equal(root.starter.kind, "outside");
  assert.equal(root.status, "waiting");
  assert.equal(root.taskKey, "NM-3430");
  assert.equal(root.pr?.number, 41);
  assert.equal(root.projectName, "npi-manager");
  assert.equal(root.hostLabel, "MacBook Pro");

  const deskRun = runs.find((run) => run.rootId === "thr_deskrun001");
  assert.equal(deskRun.starter.kind, "desk");
  assert.equal(deskRun.starter.label, "Chief desk");
  assert.equal(deskRun.status, "blocked");
  // Why and since when: the newest `Blocked:` comment on NM-3500, not the newest comment.
  assert.equal(deskRun.statusReason, "waiting on legal to approve the new copy");
  assert.equal(deskRun.since, Date.parse(at(2 * HOUR)));

  const failed = runs.find((run) => run.rootId === "thr_failed0001");
  assert.equal(failed.status, "failed");
  assert.equal(failed.since, Date.parse(at(5 * HOUR)), "since its failed turn ended");
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a BB without the Bots, Trail or Tasks plugin indexes its runs and lists none of them as not answering", async () => {
  const world = {
    threads: THREADS,
    events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)),
    plugins: [
      { id: "bb--github-pr-status", status: "running" },
      { id: "trail", status: "disabled" },
    ],
  };
  const { harness, hostCalls } = await start({}, {}, world);
  await indexOnce(harness);
  const { runs, sources } = await harness.callRpc("runs_list", null);

  assert.deepEqual(sources.unavailable, []);
  const called = new Set(harness.sdk.callsTo("plugins.callRpc").map(([input]) => input.pluginId));
  assert.deepEqual([...called], ["bb--github-pr-status"]);
  // With no Bots plugin the Chief thread is not a desk, so its child is part of its run.
  assert.deepEqual(runs.map((run) => run.rootId).sort(), ["thr_desk000001", "thr_failed0001", "thr_root000001"]);
  const root = runs.find((run) => run.rootId === "thr_root000001");
  assert.equal(root.starter.kind, "outside");
  assert.equal(root.pr?.number, 41);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("the run page lists every agent, its turns on the timeline and the wait", async () => {
  const { harness, hostCalls } = await start();
  await indexOnce(harness);
  const detail = await harness.callRpc("run_detail", { rootId: "thr_root000001" });

  assert.deepEqual(detail.agents.map((agent) => agent.threadId), ["thr_root000001", "thr_child00001", "thr_review0001"]);
  assert.deepEqual(detail.agents.map((agent) => agent.column), ["lead", "build", "review"]);
  assert.equal(detail.blocks.filter((block) => block.kind === "turn").length, 3);
  assert.equal(detail.blocks.find((block) => block.threadId === "thr_child00001").end, null, "the running turn stays open");
  assert.equal(detail.artifacts.prs[0].number, 41);
  assert.equal(await harness.callRpc("run_detail", { rootId: "thr_missing001" }), null);
  await assert.rejects(harness.callRpc("run_detail", { rootId: "../etc" }));
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a second pass reads only events past each thread's cursor", async () => {
  const { harness } = await start();
  await indexOnce(harness);
  const firstReads = eventReads(harness).length;
  assert.ok(firstReads >= 6);

  // Only the running thread is read again, and only past its last sequence.
  EVENTS.thr_child00001.push(completed(5 * MIN));
  await indexOnce(harness);
  const again = eventReads(harness).slice(firstReads).map(([input]) => input);
  assert.deepEqual(
    again.map((input) => input.threadId),
    ["thr_child00001"],
  );
  assert.equal(again[0].afterSeq, EVENTS.thr_child00001.at(-2).seq);
  const detail = await harness.callRpc("run_detail", { rootId: "thr_root000001" });
  assert.notEqual(detail.blocks.find((block) => block.threadId === "thr_child00001").end, null);
  EVENTS.thr_child00001.pop();
  await harness.dispose();
});

test("a run page carries the selected agent's conversation from the index, with closing replies the service read", async () => {
  const { harness } = await start();
  await indexOnce(harness);
  // The pass read each recent finished turn's reply with one small look back from its end.
  const reads = replyReads(harness).map(([input]) => input);
  assert.ok(reads.length >= 3);
  for (const input of reads) {
    assert.deepEqual(input.types, ["item/completed"]);
    assert.equal(input.order, "desc");
    assert.ok(Number(input.limit) <= 8);
  }
  const callsBefore = harness.sdk.callsTo("threads.events.list").length;
  const detail = await harness.callRpc("run_detail", { rootId: "thr_root000001" });
  assert.equal(harness.sdk.callsTo("threads.events.list").length, callsBefore, "the handler reads only the store");
  assert.equal(detail.conversation.threadId, "thr_root000001");
  assert.deepEqual(
    detail.conversation.rows.map((row) => [row.kind, row.preview ?? null]),
    [
      ["message", "go"],
      ["reply", "The run index is built."],
    ],
  );
  assert.equal(detail.conversation.rows[1].text, "The run index is built.\n\nDetails: 6 threads, 2 runs.");
  assert.equal(detail.conversation.rows[0].from.label, "You");

  // Another agent of the run: its own conversation, with the open turn working.
  const child = await harness.callRpc("run_detail", { rootId: "thr_root000001", threadId: "thr_child00001" });
  assert.deepEqual(child.conversation.rows.map((row) => row.kind), ["message", "working"]);
  assert.equal(child.conversation.rows[0].from.label, "Parent agent");
  // A thread outside the run has no conversation on this page.
  assert.equal((await harness.callRpc("run_detail", { rootId: "thr_root000001", threadId: "thr_failed0001" })).conversation, null);
  await harness.dispose();
});

test("the dashboard runs only the configured metrics command and keeps its JSON", async () => {
  const empty = await start();
  const before = await empty.harness.callRpc("dashboard_get", { projectId: null });
  assert.equal(before.projectId, "proj_npi");
  assert.equal(before.command, null);
  await empty.harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  assert.equal(empty.hostCalls.length, 0, "no command is set, so nothing runs");
  await empty.harness.dispose();

  const command = "node scripts/metrics.mjs --since 7d --json";
  const { harness, hostCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: command }]) });
  const started = await harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  assert.equal(started.command, command);
  assert.equal(started.refreshing, true, "Refresh returns at once; the command runs on in the background");
  const view = await eventually(async () => {
    const current = await harness.callRpc("dashboard_get", { projectId: "proj_npi" });
    return current.refreshing ? null : current;
  });
  assert.equal(hostCalls.length, 1);
  assert.equal(hostCalls[0].hostId, "host_mbp");
  assert.equal(hostCalls[0].input.cwd, "/work/npi-manager");
  assert.equal(hostCalls[0].input.command, command);
  assert.equal(view.hosts[0].ok, true);
  assert.equal(JSON.parse(view.hosts[0].output).totals.prsMerged, 53);

  await harness.runSchedule("metrics");
  assert.equal(hostCalls.length, 2);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

// ---------- NM-3873: the project id, the date range, Spending ----------

const { commandEnv } = await import("../src/host-contract.ts");
const { parseMetrics } = await import("../src/metrics.ts");
const RANGED = "npm run --silent metrics:factory -- --since {since} --until {until} --json";
const FIXED = "npm run --silent metrics:factory -- --since 7d --json";
/** The metrics document as a command prints it before anything reports spending or scorers. */
const BARE = (() => {
  const { spending, scorers, ...rest } = JSON.parse(METRICS);
  return JSON.stringify(rest);
})();
const SPEND = JSON.parse(METRICS).spending;
const TWO_HOSTS = {
  ...DEFAULT_WORLD,
  projectSources: [
    { hostId: "host_mini", path: "/Users/p/Projects/npi-manager" },
    { hostId: "host_mbp", path: "/work/npi-manager" },
  ],
  hosts: [
    { id: "host_mini", name: "Mac mini" },
    { id: "host_mbp", name: "MacBook Pro" },
  ],
};
/** The bare document for the range a filled command names, as metrics:factory prints it. */
const windowed = (command) => {
  const match = /--since (\S+) --until (\S+) --json/.exec(command ?? "");
  if (match === null) return BARE;
  const doc = JSON.parse(BARE);
  return JSON.stringify({ ...doc, window: { ...doc.window, since: match[1], until: match[2] } });
};
/** BB's server runs on the mini: only its worker finds the plugin's store. */
const storeOnMini = (overrides = {}) => (call) => {
  if (call.method === "spending") {
    if (call.hostId !== "host_mini") return { local: false, spending: null, error: null, durationMs: 3 };
    return { local: true, spending: JSON.stringify(SPEND), error: null, durationMs: 9000, ...overrides };
  }
  return ran(windowed(call.input.command));
};
const isoNear = (iso, ms, what) => assert.ok(Math.abs(Date.parse(iso) - ms) < 60_000, `${what}: ${iso} is not near ${new Date(ms).toISOString()}`);
const filled = (command) => {
  const match = /--since (\S+) --until (\S+) --json/.exec(command);
  assert.ok(match, `the placeholders were not filled: ${command}`);
  return { since: match[1], until: match[2] };
};
const runsOf = (hostCalls, method = "run_command") => hostCalls.filter((call) => call.method === method);

test("every project command runs with its BB project id, so a checkout whose remote moved still names its project", async () => {
  const { harness, hostCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: FIXED, verification: "node scripts/verification.mjs" }]) });
  await harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  await settled(harness, "dashboard_get");
  await harness.runSchedule("verification-rows");
  const commands = runsOf(hostCalls);
  assert.equal(commands.length, 2);
  for (const call of commands) assert.equal(call.input.projectId, "proj_npi", call.input.command);
  // The worker hands it to the command as BB_PROJECT_ID, which metrics:factory reads when it has no --project.
  const env = commandEnv({ PATH: "/usr/bin", HOME: "/Users/p" }, "proj_npi");
  assert.equal(env.BB_PROJECT_ID, "proj_npi");
  assert.equal(env.HOME, "/Users/p");
  assert.equal(env.NO_COLOR, "1");
  await harness.dispose();
});

test("the dashboard's range reaches the metrics command through {since} and {until}, and each range keeps its own result", async () => {
  const { harness, hostCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: RANGED }]) }, {}, { ...DEFAULT_WORLD, hostResult: storeOnMini() });
  const started = await harness.callRpc("dashboard_refresh", { projectId: "proj_npi", range: "30d" });
  assert.equal(started.range, "30d");
  assert.equal(started.rangeApplies, true);
  const thirty = await settled(harness, "dashboard_get", "proj_npi", "30d");
  const [first] = runsOf(hostCalls);
  const window = filled(first.input.command);
  isoNear(window.since, Date.now() - 30 * 24 * HOUR, "30d since");
  isoNear(window.until, Date.now(), "30d until");
  assert.equal(thirty.hosts[0].ok, true, thirty.hosts[0].error);

  // The default range has not run, so it holds nothing yet, and asking for it starts it.
  const seven = await harness.callRpc("dashboard_get", { projectId: "proj_npi", range: "7d" });
  assert.equal(seven.range, "7d");
  assert.equal(seven.refreshing, true, "a range with no result runs when the page asks for it");
  await settled(harness, "dashboard_get", "proj_npi", "7d");
  isoNear(filled(runsOf(hostCalls)[1].input.command).since, Date.now() - 7 * 24 * HOUR, "7d since");
  assert.equal(runsOf(hostCalls).length, 2);
  assert.equal((await harness.callRpc("dashboard_get", { projectId: "proj_npi", range: "30d" })).hosts[0].ranAt, thirty.hosts[0].ranAt, "the 30-day result is still there");

  // A range result over an hour old runs again when the page asks, and its last numbers stay on screen meanwhile.
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * HOUR;
  try {
    const stale = await harness.callRpc("dashboard_get", { projectId: "proj_npi", range: "30d" });
    assert.equal(stale.refreshing, true, "a stale range runs again");
    assert.equal(stale.hosts[0].output, thirty.hosts[0].output, "the cached result is still shown");
    await settled(harness, "dashboard_get", "proj_npi", "30d");
    assert.equal(runsOf(hostCalls).length, 3);
  } finally {
    Date.now = realNow;
  }

  // Whole days: the command gets the first day's start and the day after the last.
  await harness.callRpc("dashboard_refresh", { projectId: "proj_npi", range: "2026-12-01..2026-12-07" });
  await settled(harness, "dashboard_get", "proj_npi", "2026-12-01..2026-12-07");
  assert.deepEqual(filled(runsOf(hostCalls)[3].input.command), { since: "2026-12-01T00:00:00.000Z", until: "2026-12-08T00:00:00.000Z" });

  // The hourly run keeps the default range current, and only that one.
  await harness.runSchedule("metrics");
  assert.equal(runsOf(hostCalls).length, 5);
  isoNear(filled(runsOf(hostCalls)[4].input.command).since, Date.now() - 7 * 24 * HOUR, "hourly since");
  await assert.rejects(harness.callRpc("dashboard_get", { projectId: "proj_npi", range: "2026-12-07..2026-12-01" }), "a range the picker cannot make is refused");
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a metrics command with its own fixed window says it cannot take a range, and shows its default result", async () => {
  const { harness, hostCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: FIXED }]) }, {}, { ...DEFAULT_WORLD, hostResult: storeOnMini() });
  await harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  const seven = await settled(harness, "dashboard_get");
  const thirty = await harness.callRpc("dashboard_get", { projectId: "proj_npi", range: "30d" });
  assert.equal(thirty.rangeApplies, false);
  assert.equal(thirty.refreshing, false);
  assert.deepEqual(thirty.hosts, seven.hosts, "the default result, never a 30-day label on 7 days of numbers");
  await harness.callRpc("dashboard_refresh", { projectId: "proj_npi", range: "30d" });
  assert.equal(runsOf(hostCalls).length, 1, "nothing ran for a range the command cannot take");
  assert.equal(runsOf(hostCalls)[0].input.command, FIXED);
  await harness.dispose();
});

test("Spending comes from the plugin's own store on the BB server host, for the same window and merged PRs", async () => {
  const { harness, hostCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: RANGED }]) }, {}, { ...TWO_HOSTS, hostResult: storeOnMini() });
  await indexOnce(harness);
  await harness.callRpc("dashboard_refresh", { projectId: "proj_npi", range: "14d" });
  const view = await settled(harness, "dashboard_get", "proj_npi", "14d");
  const byHost = Object.fromEntries(view.hosts.map((entry) => [entry.hostId, parseMetrics(entry.output)]));
  assert.equal(byHost.host_mini.ok, true);
  assert.equal(byHost.host_mini.metrics.coverage.spending, "complete");
  assert.equal(byHost.host_mini.metrics.spending.totals.costUsd, SPEND.totals.costUsd);
  assert.equal(byHost.host_mbp.metrics.spending, null, "the laptop holds no store, so its report has no spending");

  // Spending covers the report's own window, which is the range the command was given.
  const spendCalls = runsOf(hostCalls, "spending");
  const mini = spendCalls.find((call) => call.hostId === "host_mini");
  const printed = filled(runsOf(hostCalls).find((call) => call.hostId === "host_mini").input.command);
  assert.equal(mini.input.since, new Date(printed.since).toISOString());
  assert.equal(mini.input.until, new Date(printed.until).toISOString());
  assert.equal(mini.input.mergedPrs, 53, "cost per merged PR divides by the same report's merged PRs");
  assert.equal(mini.input.projectId, "proj_npi", "only this project's threads are priced");

  // Scorers come with the report too: what the index knows of this project's runs in the window.
  assert.equal(byHost.host_mini.metrics.coverage.scorers, "complete");
  assert.equal(byHost.host_mini.metrics.scorers.firstPassVerification.total, 0);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a spending read that fails says why, and a report that prints its own spending keeps it", async () => {
  const failing = await start(
    { projectCommands: JSON.stringify([{ project: "proj_npi", metrics: RANGED }]) },
    {},
    { ...TWO_HOSTS, hostResult: storeOnMini({ spending: null, error: "No Factory store at /x/data.db." }) },
  );
  await indexOnce(failing.harness);
  await failing.harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  const view = await settled(failing.harness, "dashboard_get");
  const mini = parseMetrics(view.hosts.find((entry) => entry.hostId === "host_mini").output).metrics;
  assert.equal(mini.coverage.spending, "unavailable");
  assert.ok(mini.coverageNotes.includes("spending: the plugin's store could not be read on Mac mini; the plugin log has the error."), mini.coverageNotes.join(" | "));
  assert.ok(!mini.coverageNotes.some((note) => note.includes("/x/data.db")), "a path on the machine never reaches the page");
  await failing.harness.dispose();

  const printed = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: RANGED }]) }, {}, { ...TWO_HOSTS, hostResult: (call) => (call.method === "spending" ? assert.fail("spending was read again") : ran(METRICS)) });
  await printed.harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  const kept = await settled(printed.harness, "dashboard_get");
  assert.deepEqual(parseMetrics(kept.hosts[0].output).metrics.spending, parseMetrics(METRICS).metrics.spending);
  assert.deepEqual(parseMetrics(kept.hosts[0].output).metrics.scorers, parseMetrics(METRICS).metrics.scorers);
  await printed.harness.dispose();
});

test("a range that starts before the index window reads spending and scorers as unavailable, never complete", async () => {
  const { harness, hostCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: RANGED }]) }, {}, { ...TWO_HOSTS, hostResult: storeOnMini() });
  await indexOnce(harness);
  await harness.callRpc("dashboard_refresh", { projectId: "proj_npi", range: "30d" });
  const view = await settled(harness, "dashboard_get", "proj_npi", "30d");
  const mini = parseMetrics(view.hosts.find((entry) => entry.hostId === "host_mini").output).metrics;
  assert.equal(mini.coverage.spending, "unavailable");
  assert.equal(mini.coverage.scorers, "unavailable");
  for (const section of ["spending", "scorers"]) {
    assert.ok(
      mini.coverageNotes.some((note) => note.startsWith(`${section}: Factory keeps 14 days of runs`)),
      `${section} says why: ${mini.coverageNotes.join(" | ")}`,
    );
  }
  assert.equal(runsOf(hostCalls, "spending").length, 0, "the store is not read for a range it cannot cover");
  await harness.dispose();
});

test("project commands must name BB projects", async () => {
  const { harness } = await start();
  await assert.rejects(harness.setSettings({ projectCommands: '[{"project": "npi", "metrics": "true"}]' }));
  await assert.rejects(harness.setSettings({ projectCommands: '[{"project": "proj_npi", "deploy": "./ship"}]' }));
  await harness.setSettings({ projectCommands: '[{"project": "proj_npi", "verification": "node scripts/verification.mjs"}]' });
  await harness.dispose();
});

// ---------- the Engineering tab (FV-11, NM-3448) ----------

const SCORE = "npm run --silent factory:score -- --json";
const METRICS_CMD = "node scripts/metrics.mjs --since 7d --json";
const ran = (stdout, overrides = {}) => ({ code: 0, stdout, stderr: "", durationMs: 4200, truncated: false, timedOut: false, ...overrides });
/** The score for the engineering command, the metrics document for anything else. */
const byCommand = (score = () => ran(ENGINEERING)) => (call) => (call.input.command === SCORE ? score(call) : ran(METRICS));

async function settled(harness, method, projectId = "proj_npi", range) {
  return eventually(async () => {
    const view = await harness.callRpc(method, range === undefined ? { projectId } : { projectId, range });
    return view.refreshing ? null : view;
  });
}

test("Engineering runs only the configured engineering command, in the background, and keeps its report", async () => {
  const empty = await start();
  const before = await empty.harness.callRpc("engineering_get", { projectId: null });
  assert.equal(before.projectId, "proj_npi");
  assert.equal(before.command, null);
  assert.deepEqual(before.projects, [{ id: "proj_npi", name: "npi-manager", configured: false }]);
  await empty.harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  await empty.harness.runSchedule("engineering");
  assert.equal(empty.hostCalls.length, 0, "no engineering command is set, so nothing runs");
  await empty.harness.dispose();

  const { harness, hostCalls } = await start(
    { projectCommands: JSON.stringify([{ project: "proj_npi", metrics: METRICS_CMD, engineering: SCORE }]) },
    {},
    { ...DEFAULT_WORLD, hostResult: byCommand() },
  );
  const started = await harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  assert.equal(started.command, SCORE);
  assert.equal(started.refreshing, true, "Refresh returns at once; the command runs on in the background");
  const view = await settled(harness, "engineering_get");
  assert.deepEqual(view.projects, [{ id: "proj_npi", name: "npi-manager", configured: true }]);
  assert.equal(hostCalls.length, 1, "only the engineering command ran");
  assert.equal(hostCalls[0].method, "run_command");
  assert.equal(hostCalls[0].hostId, "host_mbp");
  assert.equal(hostCalls[0].input.cwd, "/work/npi-manager");
  assert.equal(hostCalls[0].input.command, SCORE);
  assert.equal(hostCalls[0].input.timeoutMs, COMMAND_TIMEOUT_MAX_MS, "factory:score runs two producers, so it gets the longest timeout the host allows");
  assert.equal(view.hosts.length, 1);
  assert.equal(view.hosts[0].ok, true);
  assert.equal(view.hosts[0].error, null);
  const parsed = parseEngineering(view.hosts[0].output);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.report, JSON.parse(ENGINEERING));

  const dashboard = await harness.callRpc("dashboard_get", { projectId: "proj_npi" });
  assert.equal(dashboard.command, METRICS_CMD);
  assert.equal(dashboard.hosts[0].ranAt, null, "the score is not a metrics result");

  await harness.runSchedule("engineering");
  assert.deepEqual(hostCalls.map((call) => call.input.command), [SCORE, SCORE]);
  await harness.runSchedule("metrics");
  assert.deepEqual(hostCalls.map((call) => call.input.command), [SCORE, SCORE, METRICS_CMD], "the hourly metrics run does not run the score");
  assert.equal(JSON.parse((await harness.callRpc("engineering_get", { projectId: "proj_npi" })).hosts[0].output).firedCount, 2);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("Engineering stores the redacted, bounded report, and a failed run keeps the last good one", async () => {
  const leaky = JSON.parse(ENGINEERING);
  leaky.scorers[2].evidence[0].titles.push("Leaked ghp_abcdefghijklmnopqrstuvwxyz0123 in a review");
  leaky.proposals[0].title = "Rotate token=supersecretvalue123 out of the fixture";
  let next = () => ran(JSON.stringify(leaky));
  const { harness, hostCalls } = await start(
    { projectCommands: JSON.stringify([{ project: "proj_npi", engineering: SCORE }]) },
    {},
    { ...DEFAULT_WORLD, hostResult: byCommand(() => next()) },
  );
  await harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  const good = await settled(harness, "engineering_get");
  const stored = good.hosts[0].output;
  assert.equal(good.hosts[0].ok, true);
  assert.equal(stored.includes("ghp_abcdefghijklmnopqrstuvwxyz0123"), false, "a token in an evidence title is never stored");
  assert.equal(stored.includes("supersecretvalue123"), false);
  assert.ok(stored.includes("[redacted]"));
  assert.equal(parseEngineering(stored).ok, true);

  next = () => ran(`\n> npi-manager@0.1.0 factory:score\n> node scripts/dev/factory-score.mjs --json\n\n${ENGINEERING}`);
  await harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  const banner = await settled(harness, "engineering_get");
  assert.equal(banner.hosts[0].ok, false);
  assert.match(banner.hosts[0].error, /--silent/);
  assert.equal(banner.hosts[0].output, stored, "the last good report stays");

  next = () => ran("", { code: 2, stderr: "Factory score rejected: Rule scripts/dev/factory-rules/x.json rejected: allowedChanges \"skip-test\" weakens a measure\n" });
  await harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  const rejected = await settled(harness, "engineering_get");
  assert.equal(rejected.hosts[0].ok, false);
  assert.match(rejected.hosts[0].error, /^The command exited with 2: Factory score rejected: Rule .* weakens a measure$/);
  assert.equal(rejected.hosts[0].output, stored);

  next = () => ran("", { timedOut: true, code: null });
  await harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  assert.equal((await settled(harness, "engineering_get")).hosts[0].error, "The command timed out.");
  assert.equal(hostCalls.length, 4);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("Engineering keeps each machine's own report and names every machine", async () => {
  const world = {
    ...DEFAULT_WORLD,
    projectSources: [
      { hostId: "host_mbp", path: "/Users/me/npi-manager" },
      { hostId: "host_mini", path: "/work/npi-manager" },
    ],
    hosts: [
      { id: "host_mbp", name: "MacBook Pro" },
      { id: "host_mini", name: "Mac mini" },
    ],
    hostResult: byCommand((call) => (call.hostId === "host_mini" ? ran(ENGINEERING) : ran("", { code: 1, stderr: "npm error Missing script: \"factory:score\"\n" }))),
  };
  const { harness, hostCalls, githubCalls } = await start({ projectCommands: JSON.stringify([{ project: "proj_npi", engineering: SCORE }]) }, {}, world);
  await indexOnce(harness);
  const indexCalls = hostCalls.length;
  await harness.callRpc("engineering_refresh", { projectId: "proj_npi" });
  const view = await settled(harness, "engineering_get");
  const runs = hostCalls.slice(indexCalls).filter((call) => call.input.command === SCORE);
  assert.deepEqual(runs.map((call) => [call.hostId, call.input.cwd]), [["host_mbp", "/Users/me/npi-manager"], ["host_mini", "/work/npi-manager"]]);
  const byHost = Object.fromEntries(view.hosts.map((entry) => [entry.hostId, entry]));
  assert.deepEqual(view.hosts.map((entry) => entry.hostLabel), ["MacBook Pro", "Mac mini"]);
  assert.equal(byHost.host_mini.ok, true);
  assert.equal(parseEngineering(byHost.host_mini.output).report.firedCount, 2);
  assert.equal(byHost.host_mbp.ok, false);
  assert.equal(byHost.host_mbp.output, null, "a machine that never ran it well has no report, and none is borrowed");
  assert.match(byHost.host_mbp.error, /^The command exited with 1: npm error Missing script/);
  assertReadOnly(harness, hostCalls, githubCalls);
  await harness.dispose();
});

test("project commands stay valid without engineering, and a project's metrics and engineering commands are told apart", async () => {
  const { harness } = await start();
  await harness.setSettings({ projectCommands: JSON.stringify([{ project: "proj_npi", metrics: METRICS_CMD, verification: "node scripts/verification.mjs" }]) });
  assert.equal((await harness.callRpc("dashboard_get", { projectId: null })).projects[0].configured, true);
  const without = await harness.callRpc("engineering_get", { projectId: null });
  assert.equal(without.command, null);
  assert.equal(without.projects[0].configured, false, "a metrics command is not an engineering command");
  await harness.setSettings({ projectCommands: JSON.stringify([{ project: "proj_npi", engineering: SCORE }]) });
  assert.equal((await harness.callRpc("engineering_get", { projectId: null })).command, SCORE);
  assert.equal((await harness.callRpc("dashboard_get", { projectId: null })).command, null);
  await assert.rejects(harness.setSettings({ projectCommands: JSON.stringify([{ project: "proj_npi", engineering: "x".repeat(4001) }]) }));
  await assert.rejects(harness.setSettings({ projectCommands: JSON.stringify([{ project: "proj_npi", scorer: SCORE }]) }));
  await harness.dispose();
});

test("the first backfill reads a bounded number of pages per pass, newest threads first, and resumes where it stopped", async () => {
  // 40 idle threads, one page of events each, plus one long thread of 250 events (three pages).
  const many = Array.from({ length: 40 }, (_, index) => bbThread(`thr_bulk${String(index).padStart(6, "0")}`, { updatedAt: now - (index + 1) * MIN, title: `Bulk ${index}` }));
  const long = bbThread("thr_longthread", { updatedAt: now - 30 * 1000, title: "A long thread" });
  const longEvents = Array.from({ length: 250 }, (_, index) => ({ seq: String(index + 1), type: "turn/started", createdAt: now - HOUR + index * 1000, data: {} }));
  const world = {
    threads: [...many, long],
    events: (threadId, afterSeq, limit) =>
      threadId === "thr_longthread"
        ? longEvents.filter((event) => Number(event.seq) > Number(afterSeq)).slice(0, Number(limit))
        : [request(2 * HOUR), started(2 * HOUR - MIN), completed(HOUR)],
  };
  const { harness } = await start({}, { eventPagesPerPass: 10 }, world);

  await indexOnce(harness);
  const first = eventReads(harness).map(([input]) => input);
  assert.equal(first.length, 10, "one pass reads at most its page budget");
  assert.deepEqual(
    first.map((input) => input.threadId),
    ["thr_longthread", "thr_longthread", "thr_longthread", ...many.slice(0, 7).map((thread) => thread.id)],
    "newest threads first; the long thread is read across pages",
  );
  assert.deepEqual(first.slice(0, 3).map((input) => input.afterSeq), ["0", "100", "200"]);
  assert.equal((await harness.callRpc("runs_list", null)).sources.pendingThreads, 33);

  await indexOnce(harness);
  const second = eventReads(harness).slice(10).map(([input]) => input.threadId);
  assert.deepEqual(second, many.slice(7, 17).map((thread) => thread.id), "the next pass continues the backlog and rereads nothing");
  assert.equal((await harness.callRpc("runs_list", null)).sources.pendingThreads, 23);
  await harness.dispose();
});

test("a thread cut off mid-way resumes from its saved cursor", async () => {
  const long = bbThread("thr_longthread", { title: "A long thread" });
  const longEvents = Array.from({ length: 250 }, (_, index) => ({ seq: String(index + 1), type: "turn/started", createdAt: now - HOUR + index * 1000, data: {} }));
  const world = { threads: [long], events: (_, afterSeq, limit) => longEvents.filter((event) => Number(event.seq) > Number(afterSeq)).slice(0, Number(limit)) };
  const { harness } = await start({}, { eventPagesPerPass: 2 }, world);
  await indexOnce(harness);
  await indexOnce(harness);
  assert.deepEqual(eventReads(harness).map(([input]) => input.afterSeq), ["0", "100", "200"]);
  assert.equal((await harness.callRpc("runs_list", null)).sources.pendingThreads, 0);
  await harness.dispose();
});

test("requests are paced, a stop ends a wait at once, and the defaults keep a backfill to a few requests a second", async () => {
  const controller = new AbortController();
  const pace = createPacer(25);
  const started = Date.now();
  for (let index = 0; index < 5; index += 1) await pace(controller.signal);
  assert.ok(Date.now() - started >= 95, "five calls take at least four gaps");

  const slow = createPacer(60_000);
  await slow(controller.signal);
  const waiting = slow(controller.signal);
  const abortedAt = Date.now();
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(waiting);
  assert.ok(Date.now() - abortedAt < 500, "the minute-long wait ended with the stop");
  await assert.rejects(slow(controller.signal), "a stopped pacer starts no new wait");
  assert.ok(1000 / DEFAULT_TUNING.requestGapMs <= 4);
  assert.ok(DEFAULT_TUNING.eventPagesPerPass * DEFAULT_TUNING.requestGapMs <= 60_000, "a pass's event reads finish within a minute");
  assert.ok(DEFAULT_TUNING.minPassGapMs >= 20_000);
});

/** 40 idle threads with one page of events each; `reads` records every event read. */
function bulkWorld(reads, delayMs = 0) {
  const threads = Array.from({ length: 40 }, (_, index) => bbThread(`thr_bulk${String(index).padStart(6, "0")}`, { updatedAt: now - (index + 1) * MIN, title: `Bulk ${index}` }));
  return {
    threads,
    events: async (threadId, afterSeq) => {
      reads.push(`${threadId}@${afterSeq}`);
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return afterSeq === "0" ? [request(2 * HOUR), started(2 * HOUR - MIN), completed(HOUR)] : [];
    },
  };
}

test("the indexer stops within a second when it is stopped mid-pass or between passes", async () => {
  const reads = [];
  const { harness } = await start({}, { requestGapMs: 100, eventPagesPerPass: 1000 }, bulkWorld(reads, 30));
  const mid = harness.runService("indexer");
  await eventually(() => reads.length >= 3);
  const stoppedAt = Date.now();
  mid.controller.abort();
  await mid.done;
  assert.ok(Date.now() - stoppedAt < 1000, `stopped mid-pass in ${Date.now() - stoppedAt} ms`);
  const afterStop = reads.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(reads.length, afterStop, "no read after the stop");

  // Between passes: the service waits for its next pass and the stop ends the wait.
  const between = harness.runService("indexer");
  await eventually(async () => (await harness.callRpc("runs_list", null)).sources.indexedAt !== null, { tries: 1000 });
  const idleStop = Date.now();
  between.controller.abort();
  await between.done;
  assert.ok(Date.now() - idleStop < 1000, `stopped between passes in ${Date.now() - idleStop} ms`);
  await harness.dispose();
});

test("a reload during a backfill stops the old indexer, and the new one resumes from the saved cursors", async () => {
  const reads = [];
  const world = bulkWorld(reads);
  const first = await start({}, { requestGapMs: 40, eventPagesPerPass: 1000 }, world);
  const old = first.harness.runService("indexer");
  await eventually(() => reads.length >= 10);

  const reloadAt = Date.now();
  const next = await first.harness.lifecycle.reload(createFactoryPlugin({ ...FAST }));
  await old.done;
  assert.ok(Date.now() - reloadAt < 1000, `the old service stopped ${Date.now() - reloadAt} ms after the reload`);
  const readByOld = reads.length;
  assert.ok(readByOld < 40, "the reload came mid-backfill");

  await indexOnce(next.harness);
  const { runs, sources } = await next.harness.callRpc("runs_list", null);
  assert.equal(sources.pendingThreads, 0);
  assert.equal(runs.length, 40);
  assert.equal(new Set(reads).size, reads.length, "no thread was read twice from the same cursor");
  await next.harness.dispose();
});

test("RPC handlers only read what the service stored; a run page's tasks are read in the background", async () => {
  const { harness } = await start();
  const before = await harness.callRpc("runs_list", null);
  assert.deepEqual(before.runs, [], "before the first build there is nothing to show, and nothing is read");
  await assert.rejects(harness.callRpc("run_detail", { rootId: "thr_root000001" }), /still loading/);
  assert.equal(harness.sdk.calls.length, 0, "the handlers read nothing");

  await indexOnce(harness);
  const callsBefore = harness.sdk.calls.length;
  const first = await harness.callRpc("run_detail", { rootId: "thr_root000001" });
  await harness.callRpc("runs_list", null);
  assert.equal(harness.sdk.calls.length, callsBefore, "neither handler made a call");
  assert.equal(first.tasksPending, true);

  // The service picks up the request, reads the run's tasks, and the page sees them on its next read.
  const { controller, done } = harness.runService("indexer");
  const filled = await eventually(async () => {
    const detail = await harness.callRpc("run_detail", { rootId: "thr_root000001" });
    return detail.tasksPending ? null : detail;
  });
  assert.equal(filled.tasksPending, false);
  assert.ok(harness.sdk.callsTo("plugins.callRpc").some(([input]) => input.method === "listAttachments"));
  controller.abort();
  await done;
  await harness.dispose();
});

test("a Trail batch that fails is halved to the thread it fails on, which later passes skip", async () => {
  const trailCalls = [];
  const world = {
    threads: THREADS,
    events: (threadId, afterSeq, limit) => eventsAfter(threadId, afterSeq, limit),
    pluginRpc: (input) => {
      if (input.pluginId === "trail") {
        trailCalls.push(input.input.keys.length);
        if (input.input.keys.includes("thr_review0001")) throw new Error("trail_view: output failed validation");
      }
      return pluginRpc(input);
    },
  };
  const { harness } = await start({}, {}, world);
  await indexOnce(harness);
  assert.deepEqual(trailCalls, [6, 3, 2, 1, 3]);
  assert.ok(!(await harness.callRpc("runs_list", null)).sources.unavailable.includes("Trail"));
  await indexOnce(harness);
  assert.deepEqual(trailCalls.slice(5), [5], "the next pass skips the thread that failed");

  // Two bad threads in one batch still stay within the batch's failure budget.
  trailCalls.length = 0;
  const twoBad = await start({}, {}, { ...world, pluginRpc: (input) => {
    if (input.pluginId === "trail") {
      trailCalls.push(input.input.keys.length);
      if (input.input.keys.includes("thr_review0001") || input.input.keys.includes("thr_deskrun001")) throw new Error("trail_view: output failed validation");
    }
    return pluginRpc(input);
  } });
  await indexOnce(twoBad.harness);
  assert.ok(!(await twoBad.harness.callRpc("runs_list", null)).sources.unavailable.includes("Trail"));
  assert.ok(trailCalls.length <= 12, `${trailCalls.length} Trail calls for two bad threads`);
  await twoBad.harness.dispose();
  await harness.dispose();
});

// ---------- a standing coordinator: the merge queue thread with weeks of children ----------

const DAY = 24 * HOUR;
/** The coordinator, a child of the Chief desk, and 160 work items over four weeks, some with a reviewer below. */
function coordinatorWorld({ lastTurn = () => "completed" } = {}) {
  const coordinator = bbThread("thr_coordinat0r", { parentThreadId: "thr_desk000001", title: "Coordinate the merge queue (NM-1788)", status: "active", createdAt: now - 28 * DAY, updatedAt: now - MIN });
  const threads = [bbThread("thr_desk000001", { title: "Chief" }), coordinator];
  const events = new Map();
  let counter = 0;
  const turnEvents = (startAt, minutes, initiator, status = "completed") => [
    { seq: String(++counter), type: "client/turn/requested", createdAt: startAt, data: { initiator, source: "tell", input: [{ type: "text", text: "go" }], execution: { model: "claude-opus-5-5", reasoningLevel: "high" } } },
    { seq: String(++counter), type: "turn/started", createdAt: startAt + 1000, data: {} },
    { seq: String(++counter), type: "turn/completed", createdAt: startAt + minutes * MIN, data: { status } },
  ];
  // The coordinator works every two hours for four weeks, then every three
  // minutes on its last, busy day: more turns in one day than a page draws.
  const steady = Array.from({ length: 27 * 12 }, (_, index) => turnEvents(now - 28 * DAY + index * 2 * HOUR, 20, "agent"));
  const busy = Array.from({ length: 400 }, (_, index) => turnEvents(now - DAY + index * 3 * MIN, 2, "agent"));
  events.set(coordinator.id, [...steady, ...busy].flat());
  for (let item = 0; item < 160; item += 1) {
    const createdAt = now - 28 * DAY + Math.round(item * ((27.5 * DAY) / 160));
    const id = `thr_item${String(item).padStart(6, "0")}`;
    threads.push(bbThread(id, { parentThreadId: coordinator.id, title: `Qualify PR ${3600 + item} for NM-${2000 + item}`, createdAt, updatedAt: createdAt + 3 * HOUR, environmentId: `env_${id}` }));
    events.set(id, [0, 1, 2].flatMap((turn) => turnEvents(createdAt + turn * HOUR, 25, "agent", turn === 2 ? lastTurn(item) : "completed")));
    if (item % 4 === 0) {
      const reviewer = `thr_rev${String(item).padStart(7, "0")}`;
      threads.push(bbThread(reviewer, { parentThreadId: id, title: `Review PR ${3600 + item}`, createdAt: createdAt + 2 * HOUR, updatedAt: createdAt + 3 * HOUR }));
      events.set(reviewer, turnEvents(createdAt + 2 * HOUR, 30, "agent"));
    }
  }
  return {
    threads,
    events: (threadId, afterSeq, limit) => (events.get(threadId) ?? []).filter((event) => Number(event.seq) > Number(afterSeq)).slice(0, Number(limit)),
  };
}

test("a standing coordinator lists its children as work items, and its run page is bounded and served from the index", async (t) => {
  const world = coordinatorWorld();
  const { harness } = await start({}, { eventPagesPerPass: 10_000 }, world);
  await indexOnce(harness);

  const { runs } = await harness.callRpc("runs_list", null);
  const coordinator = runs.find((run) => run.rootId === "thr_coordinat0r");
  assert.equal(coordinator.workItems, 160);
  assert.equal(coordinator.threadCount, 201);
  const items = runs.filter((run) => run.partOf?.rootId === "thr_coordinat0r");
  assert.equal(items.length, 160);
  const reviewed = items.find((run) => run.rootId === "thr_item000000");
  assert.equal(reviewed.threadCount, 2, "a work item is its child and that child's own descendants");
  assert.equal(reviewed.starter.kind, "thread");
  assert.equal(reviewed.starter.label, "Coordinate the merge queue (NM-1788)");

  // The run page: no reads in the handler, a fixed time budget, and at most a day and PAGE_MAX_BLOCKS blocks.
  const callsBefore = harness.sdk.calls.length;
  let slowest = 0;
  let detail = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const startedAt = performance.now();
    detail = await harness.callRpc("run_detail", { rootId: "thr_coordinat0r" });
    slowest = Math.max(slowest, performance.now() - startedAt);
  }
  assert.equal(harness.sdk.calls.length, callsBefore, "the run page made no call: no event read, no plugin call");
  assert.ok(slowest < 250, `run_detail took ${slowest.toFixed(1)} ms; the budget is 250 ms`);
  t.diagnostic(`run_detail for 201 threads: slowest of 5 calls ${slowest.toFixed(1)} ms, ${detail.blocks.length} blocks, ${detail.agents.length} agents`);
  assert.equal(detail.blocks.length, PAGE_MAX_BLOCKS, "the busy day is capped");
  assert.ok(detail.window.clipped > 0);
  assert.equal(detail.window.earlier, detail.window.since, "Earlier continues where the cap cut off");
  assert.ok(detail.window.until - detail.window.since <= PAGE_SPAN_MS);
  assert.ok(detail.blocks.every((block) => (block.end ?? detail.now) > detail.window.since && block.start < detail.window.until));
  assert.ok(detail.agents.length > 1 && detail.agents.length < 20, `${detail.agents.length} agents listed for one span`);
  assert.equal(detail.agents[0].threadId, "thr_coordinat0r");
  assert.equal(detail.window.quietAgents, 201 - detail.agents.length);
  assert.ok(detail.artifacts.prs.length <= 30);
  assert.notEqual(detail.window.earlier, null);

  // Earlier pages back a day at a time, down to the first day.
  let page = detail;
  const spans = [detail];
  while (page.window.earlier !== null && spans.length < 40) {
    const earlier = await harness.callRpc("run_detail", { rootId: "thr_coordinat0r", until: page.window.earlier });
    assert.ok(earlier.window.until <= page.window.since + 1);
    assert.equal(earlier.window.latest, false);
    page = earlier;
    spans.push(earlier);
  }
  assert.ok(spans.length >= 28 && spans.length < 40, `${spans.length} spans cover four weeks`);
  assert.equal(page.window.earlier, null);

  // Loaded in place one after another, the spans make one timeline whose every
  // quiet stretch is collapsed, the seams between spans included.
  const merged = mergeSpans(spans);
  const busy = merged.blocks.map((block) => [block.start, block.end ?? detail.now]).sort((left, right) => left[0] - right[0]);
  let busyUntil = busy[0][1];
  let open = 0;
  for (const [start, end] of busy.slice(1)) {
    if (start - busyUntil >= 15 * MIN && !merged.gaps.some((gap) => gap.start <= busyUntil && gap.end >= start)) open += 1;
    busyUntil = Math.max(busyUntil, end);
  }
  assert.equal(open, 0, "no quiet stretch is left open between loaded spans");

  // A work item opens as its own run, inside the coordinator.
  const item = await harness.callRpc("run_detail", { rootId: "thr_item000000" });
  assert.equal(item.summary.partOf.rootId, "thr_coordinat0r");
  assert.deepEqual(item.agents.map((agent) => agent.threadId), ["thr_item000000", "thr_rev0000000"]);
  await harness.dispose();
});

test("a work item's own state wins over its task's blocked label", async () => {
  // The six newest items, recent enough for their pull requests to be read.
  // Each one's task carries `blocked`; the last two tasks are done and canceled.
  const ITEM = { merged: 154, draft: 155, ended: 156, interrupted: 157, done: 158, canceled: 159 };
  const id = (item) => `thr_item${String(item).padStart(6, "0")}`;
  const world = coordinatorWorld({ lastTurn: (item) => (item === ITEM.interrupted ? "interrupted" : "completed") });
  const tasks = Object.values(ITEM).map((item) => ({
    id: `task_${2000 + item}`,
    key: `NM-${2000 + item}`,
    title: `Task ${2000 + item}`,
    status: item === ITEM.done ? "done" : item === ITEM.canceled ? "canceled" : "in_progress",
    parentTaskId: null,
    createdAt: at(30 * 24 * HOUR),
    updatedAt: at(HOUR),
    labelIds: ["lbl_blocked"],
  }));
  const prs = new Map([
    [`env_${id(ITEM.merged)}`, { number: 3754, state: "merged" }],
    [`env_${id(ITEM.draft)}`, { number: 3755, state: "draft" }],
    [`env_${id(ITEM.done)}`, { number: 3758, state: "open" }],
  ]);
  world.pluginRpc = (call) => {
    const { pluginId, method, input } = call;
    switch (`${pluginId}.${method}`) {
      case "tasks.listTasks":
        return { tasks: listedTasks(tasks, input), nextCursor: null };
      case "tasks.getTaskByKey":
        return { task: tasks.find((task) => task.key === input.taskKey) ?? null };
      case "bb--github-pr-status.pullRequests":
        return Object.fromEntries(
          input.keys.map((key) => {
            const pr = prs.get(key);
            return [key, pr === undefined ? { outcome: "none" } : { outcome: "available", pullRequest: { ...pr, title: `PR ${pr.number}`, url: `https://github.com/example/factory/pull/${pr.number}`, inMergeQueue: false } }];
          }),
        );
      default:
        return pluginRpc(call);
    }
  };
  const { harness, hostCalls } = await start({}, { eventPagesPerPass: 10_000 }, world);
  await indexOnce(harness);

  const { runs } = await harness.callRpc("runs_list", null);
  const run = (item) => runs.find((entry) => entry.rootId === id(item));
  assert.equal(run(ITEM.merged).status, "complete", "finished: its pull request merged");
  assert.equal(run(ITEM.merged).statusReason, "PR #3754 merged");
  assert.equal(run(ITEM.ended).status, "complete", "finished: its child ended its last turn with no pull request open");
  assert.equal(run(ITEM.done).status, "complete", "finished: its task is done");
  assert.equal(run(ITEM.canceled).status, "complete", "finished: its task is canceled");
  assert.equal(run(ITEM.draft).status, "blocked", "unfinished: its pull request is still a draft");
  assert.equal(run(ITEM.draft).statusReason, `No Blocked: comment on NM-${2000 + ITEM.draft}`);
  assert.equal(run(ITEM.interrupted).status, "blocked", "unfinished: its last turn was interrupted");

  // The Runs list's Blocked count is the unfinished items only, and the run page agrees.
  const items = runs.filter((entry) => entry.partOf?.rootId === "thr_coordinat0r");
  assert.deepEqual(items.filter((entry) => entry.status === "blocked").map((entry) => entry.rootId).sort(), [id(ITEM.draft), id(ITEM.interrupted)]);
  assert.equal((await harness.callRpc("run_detail", { rootId: id(ITEM.ended) })).summary.status, "complete");
  assert.equal((await harness.callRpc("run_detail", { rootId: id(ITEM.interrupted) })).summary.status, "blocked");
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("receipts join a run by its worktree and by the commits on its pull request's branch, with the PR's hosted checks", async () => {
  const row = (sessionId, worktree, headSha, host, status = "passed") =>
    JSON.stringify({ sessionId, sessionStatus: "complete", superseded: false, worktree, headSha, host: { label: host }, commandId: `${sessionId}-lint`, requirement: "lint", script: "npm run lint", startedAt: new Date(now - HOUR).toISOString(), finishedAt: new Date(now - HOUR + MIN).toISOString(), status });
  const world = {
    threads: THREADS,
    events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)),
    hostStdout: [
      row("vs_worktree", "/work/npi-manager-thr_root000001", EARLIER_SHA, "MacBook Pro"),
      row("vs_orb", "/orb/npi-manager", HEAD_SHA, "orb-3"),
      row("vs_other", "/orb/npi-manager", "ffffffffffffffffffffffffffffffffffffffff", "orb-3", "failed"),
    ].join("\n"),
    pluginRpc: (call) =>
      call.pluginId === "bb--github-pr-status"
        ? Object.fromEntries(
            call.input.keys.map((id) => [
              id,
              id === "env_thr_root000001"
                ? { outcome: "available", pullRequest: { number: 41, title: "Factory views", url: "https://github.com/example/factory/pull/41", state: "open", inMergeQueue: false, checks: { state: "failing", totalCount: 9, passedCount: 7, failedCount: 1, pendingCount: 1 } } }
                : { outcome: "none" },
            ]),
          )
        : pluginRpc(call),
  };
  const { harness } = await start({ projectCommands: '[{"project": "proj_npi", "verification": "node scripts/verification.mjs"}]' }, {}, world);
  await indexOnce(harness);
  await harness.runSchedule("verification-rows");
  const detail = await eventually(async () => {
    const page = await harness.callRpc("run_detail", { rootId: "thr_root000001" });
    return page.artifacts.receipts.length >= 2 ? page : null;
  });
  const receipts = new Map(detail.artifacts.receipts.map((receipt) => [receipt.sessionId, receipt]));
  assert.equal(receipts.get("vs_worktree")?.matchedBy, "worktree");
  assert.equal(receipts.get("vs_orb")?.matchedBy, "head", "an orb's command on the PR's head joins by commit");
  assert.equal(receipts.get("vs_orb")?.hostLabel, "orb-3");
  assert.ok(!receipts.has("vs_other"), "a commit on no run branch stays out");
  assert.deepEqual(detail.artifacts.prs[0].checks, { state: "failing", total: 9, passed: 7, failed: 1, pending: 1 });
  await harness.dispose();
});

test("the check-ins: decisions and approvals with their run, in-progress tasks with their threads and gates, and status changes", async () => {
  const DAY = 24 * HOUR;
  const task = (key, overrides) => ({ id: `task_${key.slice(3)}`, key, title: `Task ${key}`, status: "in_progress", parentTaskId: null, createdAt: at(10 * DAY), updatedAt: at(3 * DAY), labelIds: [], dueDate: null, description: "", ...overrides });
  const tasks = [
    task("NM-3430", { title: "Build Factory views", updatedAt: at(2 * HOUR) }),
    task("NM-3500", { title: "Fix the login copy", updatedAt: at(HOUR), labelIds: ["lbl_blocked"] }),
    task("NM-3510", { title: "Wire the reports" }),
    task("NM-3520", { title: "Gated on a handoff" }),
    task("NM-3521", { title: "Nobody is on it" }),
    // Asked from the failed run, then handed off to the review thread: answers go to the last Asker.
    task("NM-3600", {
      title: "Retire the check-ins?",
      status: "todo",
      createdAt: at(2 * HOUR),
      updatedAt: at(2 * HOUR),
      labelIds: ["lbl_decision", "lbl_approval"],
      dueDate: "2026-12-11",
      description: "Should the filters replace them?\n\nAsker: thr_failed0001\n\nHanded off to the review.\nAsker: thr_review0001",
    }),
    task("NM-3601", { title: "Approve the copy", status: "backlog", labelIds: ["lbl_approval"] }),
    task("NM-3602", { title: "An answered decision", status: "done", labelIds: ["lbl_decision"] }),
  ];
  const attached = {
    task_3430: [{ threadId: "thr_root000001", updatedAt: at(HOUR) }],
    task_3500: [{ threadId: "thr_deskrun001", updatedAt: at(4 * HOUR) }],
    task_3510: [{ threadId: "thr_gone000001", updatedAt: at(50 * HOUR) }],
    task_3520: [{ threadId: "thr_gone000002", updatedAt: at(50 * HOUR) }],
  };
  const comments = {
    task_3430: [
      { kind: "system", body: "Status changed to Todo by Peter Kim", createdAt: at(30 * HOUR) },
      { kind: "system", body: "Status changed to In progress by Peter Kim", createdAt: at(2 * HOUR) },
      { kind: "system", body: "Status changed to In Progress \u00b7 dispatched to Builder", createdAt: at(90 * MIN) },
      { kind: "user", body: "Status changed to Done by a person typing", createdAt: at(HOUR) },
    ],
  };
  const automations = [
    { id: "aut_1", name: "Wake thr_gone000002: q-3520-handoff", enabled: true, execution: { mode: "script", command: "true", env: { SECRET_TOKEN: "do-not-leak" } } },
    { id: "aut_2", name: "Wake thr_other00001: task-done NM-3521", enabled: false, execution: { mode: "script", command: "true" } },
    { id: "aut_3", name: "Wake thr_other00002: NM-35210 follow-up", enabled: true, execution: { mode: "script", command: "true" } },
  ];
  const world = {
    threads: THREADS,
    events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)),
    pluginRpc: (call) => {
      const { pluginId, method, input } = call;
      switch (`${pluginId}.${method}`) {
        case "tasks.listProjects":
          return { projects: [{ id: "tproj_nm", prefix: "NM", linkedBbProjectId: "proj_npi" }] };
        case "tasks.listLabels":
          return { labels: [{ id: "lbl_decision", name: "decision" }, { id: "lbl_approval", name: "approval" }, { id: "lbl_blocked", name: "blocked" }] };
        case "tasks.listTasks":
          return { tasks: listedTasks(tasks, input), nextCursor: null };
        case "tasks.getTaskByKey":
          return { task: tasks.find((entry) => entry.key === input.taskKey) ?? null };
        case "tasks.getTask":
          return { task: tasks.find((entry) => entry.id === input.taskId) ?? null };
        case "tasks.listComments":
          return { comments: comments[input.taskId] ?? [] };
        case "tasks.listTaskThreads":
          return { taskThreads: (attached[input.taskId] ?? []).map((entry, index) => ({ id: `tt_${index}`, taskId: input.taskId, title: entry.threadId, liveStatus: "idle", attachedAt: at(10 * DAY), ...entry })) };
        case "automations.automations_list":
          return automations;
        case "bb--github-pr-status.pullRequests":
          return Object.fromEntries(
            input.keys.map((id) =>
              id === "env_thr_root000001"
                ? [id, { outcome: "available", pullRequest: { number: 41, title: "Factory views", url: "https://github.com/example/factory/pull/41", state: "open", inMergeQueue: false, updatedAt: at(HOUR) } }]
                : [id, { outcome: "none" }],
            ),
          );
        default:
          return pluginRpc(call);
      }
    },
  };
  const { harness, hostCalls } = await start({}, {}, world);
  await indexOnce(harness);
  const result = await harness.callRpc("runs_list", null);
  const { checkIns } = result;
  assert.equal(result.runs.find((entry) => entry.rootId === "thr_root000001").pr.updatedAt, Date.parse(at(HOUR)), "the pull request's update time reaches the run");

  assert.deepEqual(
    checkIns.decisions.map(({ key, labels, dueDate, runRootId }) => ({ key, labels, dueDate, runRootId })),
    [
      { key: "NM-3600", labels: ["decision", "approval"], dueDate: "2026-12-11", runRootId: "thr_root000001" },
      { key: "NM-3601", labels: ["approval"], dueDate: null, runRootId: null },
    ],
    "open decisions and approvals, each once; the last asker's run is named; a done decision is not listed",
  );

  const watched = new Map(checkIns.inProgress.map((entry) => [entry.key, entry]));
  assert.deepEqual([...watched.keys()].sort(), ["NM-3430", "NM-3500", "NM-3510", "NM-3520", "NM-3521"]);
  assert.equal(watched.get("NM-3430").threads[0].live, true, "a thread waiting on a question is live");
  assert.equal(watched.get("NM-3430").runRootId, "thr_root000001");
  assert.deepEqual(watched.get("NM-3500").threads.map(({ live, archived }) => ({ live, archived })), [{ live: false, archived: false }]);
  assert.deepEqual(watched.get("NM-3510").threads.map(({ live, archived, movedAt }) => ({ live, archived, movedAt })), [{ live: false, archived: true, movedAt: Date.parse(at(50 * HOUR)) }], "a thread the index lacks counts as archived");
  assert.equal(watched.get("NM-3520").gate, "Wake thr_gone000002: q-3520-handoff", "a gate that wakes the task's thread keeps it off Stalled");
  assert.equal(watched.get("NM-3521").gate, null, "a disabled gate, and a gate whose condition names a key, do not count");
  assert.equal(checkIns.gatesKnown, true);
  assert.ok(checkIns.gatesCheckedAt !== null && Date.now() - checkIns.gatesCheckedAt < 60_000, "Stalled can say how old the gates are");

  const { stalled } = await import("../src/checkins.ts");
  assert.deepEqual(stalled(result.runs, checkIns, Date.now()).tasks.map((entry) => entry.key), ["NM-3521", "NM-3510"], "quiet longest first");

  assert.deepEqual(
    checkIns.statusMoves.map(({ key, to, by, dispatchedTo, changes, runRootId }) => ({ key, to, by, dispatchedTo, changes, runRootId })),
    [{ key: "NM-3430", to: "In Progress", by: null, dispatchedTo: "Builder", changes: 2, runRootId: "thr_root000001" }],
    "both formats count, only system comments, and only those in the last 24 hours",
  );

  const gateReads = harness.sdk.callsTo("plugins.callRpc").filter(([input]) => input.pluginId === "automations");
  assert.deepEqual(gateReads.map(([input]) => input.input), [{ projectId: "proj_npi" }], "one project's automations, read once");
  assert.ok(!JSON.stringify(result).includes("do-not-leak"), "an automation's environment never reaches the page");
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a run working with no new event for a day is stalled; the service reads only that thread's newest event", async () => {
  const hung = bbThread("thr_hung000001", { title: "Hung on a lease", status: "active", createdAt: now - 40 * HOUR, updatedAt: now - 30 * HOUR });
  const busy = bbThread("thr_busy000001", { title: "A long turn", status: "active", createdAt: now - 40 * HOUR, updatedAt: now - 5 * MIN });
  const events = {
    thr_hung000001: [request(40 * HOUR), started(40 * HOUR - MIN)],
    thr_busy000001: [request(40 * HOUR), started(40 * HOUR - MIN)],
  };
  const newest = { thr_hung000001: now - 30 * HOUR, thr_busy000001: now - 5 * MIN };
  const world = {
    threads: [hung, busy],
    events: (threadId, afterSeq, limit, input) =>
      input.order === "desc" ? [{ seq: "99", type: "item/completed", createdAt: newest[threadId], data: {} }] : (events[threadId] ?? []).filter((event) => Number(event.seq) > Number(afterSeq)).slice(0, Number(limit)),
  };
  const { harness, hostCalls } = await start({}, {}, world);
  await indexOnce(harness);
  const { runs, checkIns } = await harness.callRpc("runs_list", null);
  const run = (id) => runs.find((entry) => entry.rootId === id);
  assert.equal(run("thr_hung000001").lastEventAt, newest.thr_hung000001);
  assert.equal(run("thr_busy000001").lastEventAt, newest.thr_busy000001);

  const { stalled } = await import("../src/checkins.ts");
  assert.deepEqual(stalled(runs, checkIns, Date.now()).runs.map((entry) => entry.rootId), ["thr_hung000001"]);
  const latestReads = harness.sdk.callsTo("threads.events.list").filter(([input]) => input.order === "desc");
  assert.deepEqual(latestReads.map(([input]) => [input.threadId, input.limit]).sort(), [["thr_busy000001", "1"], ["thr_hung000001", "1"]]);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a BB with no threads still reads Tasks and publishes an index, so Needs you fills in", async () => {
  const tasks = [
    { id: "task_3600", key: "NM-3600", title: "Retire the check-ins?", status: "todo", parentTaskId: null, createdAt: at(HOUR), updatedAt: at(HOUR), labelIds: ["lbl_decision"], dueDate: null, description: "" },
  ];
  const world = {
    threads: [],
    events: () => [],
    pluginRpc: (call) => (call.pluginId === "tasks" && call.method === "listTasks" ? { tasks: listedTasks(tasks, call.input), nextCursor: null } : pluginRpc(call)),
  };
  const { harness, hostCalls } = await start({}, {}, world);
  await indexOnce(harness);
  const { runs, sources, checkIns } = await harness.callRpc("runs_list", null);
  assert.deepEqual(runs, []);
  assert.notEqual(sources.indexedAt, null, "the pass published an index");
  assert.deepEqual(checkIns.decisions.map((decision) => decision.key), ["NM-3600"]);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a failed thread listing keeps the last index and reads no companions", async () => {
  const world = {
    threads: THREADS,
    events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)),
  };
  const { harness, hostCalls } = await start({}, {}, world);
  await indexOnce(harness);
  const before = await harness.callRpc("runs_list", null);
  world.threads = { slice: () => { throw new Error("threads.list is down"); } };
  const companionCalls = harness.sdk.callsTo("plugins.callRpc").length;
  const { controller, done } = harness.runService("indexer");
  await eventually(async () => (await harness.callRpc("runs_list", null)).sources.unavailable.includes("BB threads"));
  controller.abort();
  await done;
  const after = await harness.callRpc("runs_list", null);
  assert.deepEqual(after.runs.map((run) => run.rootId).sort(), before.runs.map((run) => run.rootId).sort());
  assert.equal(harness.sdk.callsTo("plugins.callRpc").length, companionCalls);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("each project's automations list is read at most once in 30 minutes, however the stalling tasks change", async () => {
  const DAY = 24 * HOUR;
  const quiet = (key, threadId) => ({ id: `task_${key.slice(3)}`, key, title: key, status: "in_progress", parentTaskId: null, createdAt: at(10 * DAY), updatedAt: at(3 * DAY), labelIds: [], dueDate: null, description: "" });
  const passes = [
    [quiet("NM-3701")],
    [quiet("NM-3702")],
    [quiet("NM-3701"), quiet("NM-3703")],
  ];
  let pass = 0;
  const projectOf = { task_3701: "tproj_a", task_3702: "tproj_b", task_3703: "tproj_a" };
  const world = {
    getThread: (id) => bbThread(id, { projectId: id.endsWith("3702") ? "proj_b" : "proj_a", updatedAt: now - 48 * HOUR }),
    threads: THREADS,
    events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)),
    pluginRpc: (call) => {
      const { pluginId, method, input } = call;
      switch (`${pluginId}.${method}`) {
        case "tasks.listProjects":
          return { projects: [{ id: "tproj_a", prefix: "NM", linkedBbProjectId: "proj_a" }, { id: "tproj_b", prefix: "XB", linkedBbProjectId: "proj_b" }] };
        case "tasks.listTasks":
          return { tasks: input.statuses?.includes("in_progress") && input.labelIds === undefined ? passes[pass].filter((task) => projectOf[task.id] === input.projectId) : [], nextCursor: null };
        case "tasks.listTaskThreads":
          return { taskThreads: [attachmentTo(`thr_${input.taskId}`)] };
        case "automations.automations_list":
          return [{ name: "Wake thr_zzz: lease free", enabled: true, execution: { mode: "script", env: { TOKEN: "do-not-leak" } } }];
        default:
          return pluginRpc(call);
      }
    },
  };
  const { harness, hostCalls } = await start({}, {}, world);
  for (pass = 0; pass < passes.length; pass += 1) await indexOnce(harness);
  const reads = harness.sdk.callsTo("plugins.callRpc").filter(([input]) => input.pluginId === "automations").map(([input]) => input.input.projectId);
  assert.deepEqual(reads, ["proj_a", "proj_b"], "proj_a is not read again when its tasks stall again");
  const { checkIns } = await harness.callRpc("runs_list", null);
  assert.deepEqual(checkIns.inProgress.map((task) => task.key).sort(), ["NM-3701", "NM-3703"]);
  assert.equal(checkIns.gatesKnown, true);
  assertReadOnly(harness, hostCalls);
  await harness.dispose();
});

test("a known draft is refreshed after its thread goes cold and its merge is retained", async () => {
  const root = bbThread("thr_cold000001");
  let state = "draft";
  const reads = [];
  const world = { threads: [root], events: () => [], pluginRpc(call) {
    if (call.method !== "pullRequests") return pluginRpc(call);
    reads.push(...call.input.keys);
    return { [root.environmentId]: { outcome: "available", pullRequest: { number: 1, title: "Cold PR", url: "https://example.org/pull/1", state, updatedAt: at(HOUR) } } };
  } };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    root.updatedAt = now - 96 * HOUR;
    state = "merged";
    await indexOnce(harness);
    await indexOnce(harness);
    const { runs } = await harness.callRpc("runs_list", null);
    assert.equal(runs[0].pr?.state, "merged");
    assert.equal(reads.length, 2);
  } finally { await harness.dispose(); }
});

const quietTask = { id: "task_999", key: "NM-999", title: "Long task", status: "in_progress", parentTaskId: null,
  createdAt: at(90 * HOUR), updatedAt: at(48 * HOUR), labelIds: [] };
function quietWorld({ attachments = [], automations = [], comments = [], blocked = false } = {}) {
  const task = { ...quietTask, labelIds: blocked ? ["lbl_blocked"] : [] };
  return { threads: [], events: () => [], pluginRpc(call) {
    switch (call.method) {
      case "listProjects": return { projects: [{ id: "tproj_nm", prefix: "NM", linkedBbProjectId: "proj_npi" }] };
      case "listTasks": return { tasks: listedTasks([task], call.input), nextCursor: null };
      case "listTaskThreads": return { taskThreads: attachments };
      case "listComments": return { comments };
      case "automations_list": return automations;
      default: return pluginRpc(call);
    }
  } };
}

test("recent task comments suppress a stall without changing task.updatedAt and are cached", async () => {
  const comments = [{ kind: "agent", body: "Reviewed the drawing", createdAt: at(HOUR) }];
  const { harness } = await start({}, {}, quietWorld({ comments }));
  try {
    await indexOnce(harness);
    await indexOnce(harness);
    const { checkIns } = await harness.callRpc("runs_list", null);
    const { stalled } = await import("../src/checkins.ts");
    assert.deepEqual(stalled([], checkIns, Date.now()).tasks, []);
    assert.equal(harness.sdk.callsTo("plugins.callRpc").filter(([call]) => call.method === "listComments").length, 1);
  } finally { await harness.dispose(); }
});

for (const [label, automation] of [
  ["problem", { execution: { mode: "agent", targetThreadId: "thr_waiter" }, problem: "missing-agent-prompt" }],
  ["untargeted agent", { execution: { mode: "agent" } }],
  ["script without a colon", { name: "Wake thr_waiter someday", execution: { mode: "script" } }],
]) test(`an invalid wake recipient cannot hide stalled work: ${label}`, async () => {
  const attachments = [{ threadId: "thr_waiter", title: "Waiting", liveStatus: "completed", updatedAt: at(48 * HOUR) }];
  const automations = [{ enabled: true, name: "Wake thr_waiter: lease", ...automation }];
  const { harness } = await start({}, {}, quietWorld({ attachments, automations }));
  try {
    await indexOnce(harness);
    const { checkIns } = await harness.callRpc("runs_list", null);
    assert.equal(checkIns.inProgress[0].gate, null);
    assert.equal(checkIns.gatesKnown, true);
  } finally { await harness.dispose(); }
});

test("a newer Blocked comment refreshes the run reason without a task edit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const comments = [{ kind: "agent", body: "Blocked: Old reason", createdAt: at(48 * HOUR) }];
  const world = quietWorld({ comments, blocked: true });
  world.threads.push(bbThread("thr_block", { title: "NM-999: Long task" }));
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    t.mock.timers.tick(11 * MIN);
    comments.push({ kind: "agent", body: "Blocked: New reason", createdAt: at(HOUR) });
    await indexOnce(harness);
    const { runs } = await harness.callRpc("runs_list", null);
    assert.equal(runs[0].since, Date.parse(at(HOUR)));
    assert.equal(runs[0].statusReason, "New reason");
  } finally { await harness.dispose(); }
});

test("cold PR checks rotate across known environments within their separate budget", async () => {
  const threads = Array.from({ length: 25 }, (_, i) => bbThread(`thr_cold${i}`));
  const reads = [];
  const world = { threads, events: () => [], pluginRpc(call) {
    if (call.method !== "pullRequests") return pluginRpc(call);
    reads.push(call.input.keys);
    return Object.fromEntries(call.input.keys.map((id) => [id, { outcome: "available",
      pullRequest: { number: 1, title: id, url: `https://example.org/${id}/pull/1`, state: "open", updatedAt: at(HOUR) },
    }]));
  } };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    for (const row of threads) row.updatedAt = now - 96 * HOUR;
    await indexOnce(harness);
    await indexOnce(harness);
    assert.deepEqual(reads.map((ids) => ids.length), [25, 20, 5]);
    assert.equal(new Set(reads.slice(1).flat()).size, 25);
  } finally { await harness.dispose(); }
});

test("stall candidates wait for comment coverage and share a fair per-pass budget", async () => {
  const world = quietWorld();
  const fallback = world.pluginRpc;
  const tasks = Array.from({ length: 35 }, (_, i) => ({ ...quietTask, id: `task_${i}`, key: `NM-${i}` }));
  world.pluginRpc = (call) => call.method === "listTasks" ? { tasks: listedTasks(tasks, call.input), nextCursor: null } : fallback(call);
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    const result = () => harness.callRpc("runs_list", null);
    assert.equal((await result()).checkIns.inProgress.length, 30);
    await indexOnce(harness);
    assert.equal((await result()).checkIns.inProgress.length, 35);
    assert.equal(harness.sdk.callsTo("plugins.callRpc").filter(([input]) => input.method === "listComments").length, 35);
  } finally { await harness.dispose(); }
});

test("a different PR on a hot environment cannot erase today's terminal PR event", async () => {
  const root = bbThread("thr_reused");
  let number = 1;
  const world = { threads: [root], events: () => [], pluginRpc(call) {
    if (call.method !== "pullRequests") return pluginRpc(call);
    return { [root.environmentId]: { outcome: "available", pullRequest: {
      number, url: `https://example.org/pull/${number}`, title: "PR", state: number === 1 ? "closed" : "open", updatedAt: at(HOUR),
    } } };
  } };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    number = 2;
    await indexOnce(harness);
    const { runs } = await harness.callRpc("runs_list", null);
    const { runMoves } = await import("../src/checkins.ts");
    assert.equal(runs[0].pr.number, 2);
    assert.ok(runMoves(runs[0], now).some((move) => move.kind === "closed"));
  } finally { await harness.dispose(); }
});

const attachmentTo = (threadId) => ({ threadId, title: threadId, liveStatus: "completed", updatedAt: at(48 * HOUR) });
const observedMoves = async (harness, atTime = Date.now()) => {
  const { runs } = await harness.callRpc("runs_list", null);
  const { runMoves } = await import("../src/checkins.ts");
  return runMoves(runs[0], atTime);
};

test("read 3: hidden attached thread uses BB status and project, with one cached lookup", async () => {
  const id = "thr_hidden";
  const world = quietWorld({ attachments: [attachmentTo(id)] });
  world.getThread = () => bbThread(id, { status: "active", deletedAt: null });
  const { harness, hostCalls } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    await indexOnce(harness);
    const { runs, checkIns } = await harness.callRpc("runs_list", null);
    assert.equal(runs.length, 0);
    const [thread] = checkIns.inProgress[0].threads;
    assert.deepEqual([thread.live, thread.archived], [true, false]);
    assert.equal(harness.sdk.callsTo("threads.get").length, 1);
    assertReadOnly(harness, hostCalls);
  } finally { await harness.dispose(); }
});

for (const state of ["archived", "deleted", "not found"]) test(`read 3: ${state} target cannot gate a quiet task`, async () => {
  const id = "thr_target";
  const world = quietWorld({ attachments: [attachmentTo(id)], automations: [{ name: "Address review", enabled: true, execution: { mode: "agent", targetThreadId: id } }] });
  world.getThread = () => {
    if (state === "not found") throw Object.assign(new Error("missing"), { code: "thread_not_found" });
    return bbThread(id, { updatedAt: now - 48 * HOUR, archivedAt: state === "archived" ? now - 48 * HOUR : null, deletedAt: state === "deleted" ? now - 48 * HOUR : null });
  };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    const { checkIns } = await harness.callRpc("runs_list", null);
    assert.equal(checkIns.inProgress[0].gate, null);
    const [target] = checkIns.inProgress[0].threads;
    assert.equal(target.archived, state === "archived");
    assert.equal(Boolean(target.deleted), state !== "archived");
  } finally { await harness.dispose(); }
});

test("read 3: unresolved hidden threads await coverage, failed lookups share the budget fairly", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const attachments = Array.from({ length: 25 }, (_, i) => attachmentTo(`thr_hide${i}`));
  const world = quietWorld({ attachments });
  let broken = true;
  world.getThread = (id) => {
    if (broken) throw new Error("service temporarily unavailable");
    return bbThread(id, { createdAt: now - 90 * HOUR, updatedAt: now - 48 * HOUR, deletedAt: null });
  };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    assert.equal((await harness.callRpc("runs_list", null)).checkIns.inProgress.length, 0);
    assert.equal(harness.sdk.callsTo("threads.get").length, 20);
    broken = false;
    t.mock.timers.tick(MIN);
    await indexOnce(harness);
    assert.equal(harness.sdk.callsTo("threads.get").length, 25);
    t.mock.timers.tick(9 * MIN);
    await indexOnce(harness);
    assert.equal((await harness.callRpc("runs_list", null)).checkIns.inProgress.length, 1);
  } finally { await harness.dispose(); }
});

test("read 3: unread task-thread lists precede expired lists even after a slow pass", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const tasks = Array.from({ length: 47 }, (_, i) => ({ ...quietTask, key: `NM-${i}`, id: `task_${i}` }));
  const world = quietWorld();
  const fallback = world.pluginRpc;
  const reads = [];
  world.pluginRpc = (call) => {
    if (call.method === "listTasks") return { tasks: listedTasks(tasks, call.input), nextCursor: null };
    if (call.method === "listTaskThreads") reads.push(call.input.taskId);
    return fallback(call);
  };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    assert.equal(reads.length, 40);
    t.mock.timers.tick(11 * MIN);
    await indexOnce(harness);
    assert.deepEqual(reads.slice(40, 47), tasks.slice(40).map((task) => task.id));
  } finally { await harness.dispose(); }
});

for (const key of ["taskId", "commentsOfTaskId"]) test(`read 3: recent ${key} file upload resets quiet time and its metadata is cached`, async () => {
  const world = quietWorld();
  const fallback = world.pluginRpc;
  const inputs = [];
  world.pluginRpc = (call) => {
    if (call.method !== "listAttachments") return fallback(call);
    inputs.push(call.input);
    return { attachments: key in call.input ? [{ createdAt: at(HOUR) }] : [] };
  };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    await indexOnce(harness);
    const { checkIns } = await harness.callRpc("runs_list", null);
    assert.equal(checkIns.inProgress[0].updatedAt, Date.parse(at(HOUR)));
    assert.deepEqual(inputs, [{ taskId: quietTask.id }, { commentsOfTaskId: quietTask.id }]);
  } finally { await harness.dispose(); }
});

test("read 3: an unattached quiet task never triggers an automations list", async () => {
  const { harness } = await start({}, {}, quietWorld());
  try {
    await indexOnce(harness);
    assert.equal((await harness.callRpc("runs_list", null)).checkIns.inProgress.length, 1);
    assert.equal(harness.sdk.callsTo("plugins.callRpc").filter(([c]) => c.method === "automations_list").length, 0);
  } finally { await harness.dispose(); }
});

test("read 3: a close survives reopen and merge of the same PR until its own expiry", async () => {
  const root = bbThread("thr_pragain");
  let state = "closed";
  const world = { threads: [root], events: () => [], pluginRpc(call) {
    if (call.method !== "pullRequests") return pluginRpc(call);
    return { [root.environmentId]: { outcome: "available", pullRequest: { number: 1, title: "Reopened", url: "https://example.org/pull/1",
      state, updatedAt: state === "closed" ? at(4 * HOUR) : at(HOUR) } } };
  } };
  const { harness } = await start({}, {}, world);
  try {
    const kinds = async (time) => (await observedMoves(harness, time)).map((m) => m.kind).filter((k) => ["closed", "merged"].includes(k)).sort();
    await indexOnce(harness);
    state = "open";
    await indexOnce(harness);
    assert.deepEqual(await kinds(now), ["closed"]);
    state = "merged";
    await indexOnce(harness);
    await indexOnce(harness);
    assert.deepEqual(await kinds(now), ["closed", "merged"]);
    assert.deepEqual(await kinds(now + 20 * HOUR), ["merged"]);
  } finally { await harness.dispose(); }
});

test("read 3: a reported run ending survives a follow-up turn until its own expiry", async () => {
  const root = bbThread("thr_again", { title: "Resume the work", updatedAt: now - 2 * HOUR });
  const events = [request(3 * HOUR), started(3 * HOUR - MIN), completed(2 * HOUR)];
  const world = { threads: [root], events: (_, afterSeq, limit, input) => input.beforeSeq ? [] : events.filter((e) => +e.seq > Number(afterSeq ?? 0)).slice(0, Number(limit)) };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    const endings = async (time) => (await observedMoves(harness, time)).filter((m) => m.kind === "ended").map((m) => m.at);
    assert.deepEqual(await endings(now), [now - 2 * HOUR]);
    root.status = "active";
    root.updatedAt = now - HOUR;
    events.push(request(HOUR), started(HOUR));
    await indexOnce(harness);
    assert.equal((await harness.callRpc("runs_list", null)).runs[0].outcome, null);
    assert.deepEqual(await endings(now), [now - 2 * HOUR]);
    assert.deepEqual(await endings(now + 22 * HOUR), []);
  } finally { await harness.dispose(); }
});

test("read 3: an idle hidden thread with a pending interaction is live", async () => {
  const id = "thr_question";
  const world = quietWorld({ attachments: [attachmentTo(id)] });
  world.getThread = () => bbThread(id, { updatedAt: now - 48 * HOUR });
  world.interactions = () => [{ id: "pending-question" }];
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    const { checkIns } = await harness.callRpc("runs_list", null);
    assert.equal(checkIns.inProgress[0].threads[0].live, true);
  } finally { await harness.dispose(); }
});

test("read 3: observed task status changes survive the task leaving the covered lists", async () => {
  const task = { ...quietTask, updatedAt: at(3 * HOUR) };
  let visible = true;
  const world = quietWorld({ comments: [{ kind: "system", body: "Status changed to In progress by Peter", createdAt: at(3 * HOUR) }] });
  const fallback = world.pluginRpc;
  world.pluginRpc = (call) => call.method === "listTasks" ? { tasks: listedTasks(visible ? [task] : [], call.input), nextCursor: null } : fallback(call);
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    visible = false;
    await indexOnce(harness);
    const { checkIns } = await harness.callRpc("runs_list", null);
    assert.deepEqual(checkIns.statusMoves.map((move) => move.at), [Date.parse(at(3 * HOUR))]);
  } finally { await harness.dispose(); }
});

test("read 3: a failing working-thread event probe cannot starve other working threads", async () => {
  const threads = Array.from({ length: 23 }, (_, i) => bbThread(`thr_probe${i}`, { createdAt: now - 48 * HOUR, updatedAt: now - 48 * HOUR, status: "active" }));
  const reads = [];
  const world = { threads, events: (id, after, limit, input) => {
    if (input.order !== "desc") return [];
    reads.push(id);
    if (id === threads[0].id) throw new Error("temporarily unavailable");
    return [{ seq: "1", createdAt: now - 48 * HOUR }];
  } };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    await indexOnce(harness);
    assert.deepEqual(reads, threads.map((t) => t.id));
    const { runs } = await harness.callRpc("runs_list", null);
    assert.equal(runs.find((r) => r.rootId === threads.at(-1).id).lastEventAt, now - 48 * HOUR);
  } finally { await harness.dispose(); }
});

test("read 3: a later edit to a continuously closed PR cannot change the date of its observed close", async () => {
  const root = bbThread("thr_prnote");
  let updatedAt = at(5 * HOUR);
  const world = { threads: [root], events: () => [], pluginRpc(call) {
    if (call.method !== "pullRequests") return pluginRpc(call);
    return { [root.environmentId]: { outcome: "available", pullRequest: { number: 1, title: "Edited", url: "https://example.org/pull/1", state: "closed", updatedAt } } };
  } };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    updatedAt = at(HOUR);
    await indexOnce(harness);
    assert.deepEqual((await observedMoves(harness)).filter((m) => m.kind === "closed").map((m) => m.at), [Date.parse(at(5 * HOUR))]);
  } finally { await harness.dispose(); }
});

test("read 3: gate queries use the hidden recipient's project and skip archived-only projects", async () => {
  const world = quietWorld({ attachments: [attachmentTo("thr_sleep"), attachmentTo("thr_archive")] });
  const fallback = world.pluginRpc;
  const projects = [];
  world.pluginRpc = (call) => {
    if (call.method === "automations_list") {
      projects.push(call.input.projectId);
      if (call.input.projectId === "proj_hidden") return [{ name: "Resume", enabled: true, execution: { mode: "agent", targetThreadId: "thr_sleep" } }];
    }
    return fallback(call);
  };
  world.getThread = (id) => bbThread(id, { archivedAt: id === "thr_archive" ? now - 48 * HOUR : null,
    projectId: id === "thr_archive" ? "proj_archive" : "proj_hidden", updatedAt: now - 48 * HOUR });
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    assert.deepEqual(projects.sort(), ["proj_hidden", "proj_npi"]);
    assert.equal((await harness.callRpc("runs_list", null)).checkIns.inProgress[0].gate, "Resume");
  } finally { await harness.dispose(); }
});

test("read 3: partial upload coverage suppresses a quiet task and retries after the cache expires", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const world = quietWorld();
  const fallback = world.pluginRpc;
  let failed = true;
  world.pluginRpc = (call) => {
    if (failed && call.method === "listAttachments" && call.input.commentsOfTaskId) throw new Error("source unavailable");
    return fallback(call);
  };
  const { harness } = await start({}, {}, world);
  try {
    await indexOnce(harness);
    assert.equal((await harness.callRpc("runs_list", null)).checkIns.inProgress.length, 0);
    failed = false;
    t.mock.timers.tick(10 * MIN);
    await indexOnce(harness);
    assert.equal((await harness.callRpc("runs_list", null)).checkIns.inProgress.length, 1);
  } finally { await harness.dispose(); }
});

// ---------- Contributors (NM-3477) ----------

const GH_NOW = new Date(now).toISOString();
function githubReply(repo, prs, issues = [], viewer = "Owner-Me") {
  const open = [...prs, ...issues].filter((node) => node.state === "OPEN");
  return JSON.stringify({ data: { viewer: { login: viewer }, prs: { issueCount: prs.length, nodes: prs }, issues: { issueCount: issues.length, nodes: issues }, open: { issueCount: open.length, nodes: open } } });
}
const ghOk = (stdout) => ({ code: 0, stdout, stderr: "", durationMs: 1, timedOut: false });
/**
 * One Contributors round: the service runs until the contributors loop has
 * read both sources after an index pass, then stops. The index pass never
 * waits for it.
 */
async function refreshOnce(harness) {
  const before = (await harness.callRpc("contributors_list", null)).readAt;
  const { controller, done } = harness.runService("indexer");
  try {
    await eventually(async () => {
      const view = await harness.callRpc("contributors_list", null);
      return view.readAt !== null && view.readAt !== before;
    });
  } finally {
    controller.abort();
    await done;
  }
}
const ghPrNode = (number, login, overrides = {}) => ({
  __typename: "PullRequest", number, title: `PR ${number}`, url: `https://github.com/example/factory/pull/${number}`, state: "OPEN", isDraft: false, reviewDecision: null,
  createdAt: GH_NOW, updatedAt: GH_NOW, author: { login }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...overrides,
});
const DISCORD_THREADS = [
  { threadId: "700000000000000001", guildId: "900000000000000001", channelId: "800000000000000001", authorId: "100000000000001001", authorName: "Avery Lane", githubLogin: "avery-lane", request: "Add CSV export", state: "started", openQuestion: null, runThreadId: "thr_root000001", taskKey: null, createdAt: now - 30 * MIN },
  { threadId: "700000000000000002", guildId: null, channelId: "800000000000000001", authorId: "100000000000004321", authorName: null, githubLogin: null, request: "The export button is grey", state: "asked", openQuestion: "Pick one: bug-fix, question", runThreadId: null, taskKey: null, createdAt: now - 70 * MIN },
];
function discordRpc(overrides = {}) {
  return (input) => {
    const key = `${input.pluginId}.${input.method}`;
    if (key === "discord-notifications.contributors.threads") return overrides.threads ?? { available: true, threads: DISCORD_THREADS };
    if (key === "discord-notifications.starts.authors") {
      if (overrides.authors) return overrides.authors;
      return Object.fromEntries(input.input.runThreadIds.filter((id) => id === "thr_root000001").map((id) => [id, { authorId: "100000000000001001", authorName: "Avery Lane", githubLogin: "avery-lane" }]));
    }
    return pluginRpc(input);
  };
}
const worldWith = (extra) => ({
  threads: THREADS,
  events: (threadId, afterSeq, limit, input) => (input.beforeSeq !== undefined ? itemsBefore(threadId, input.beforeSeq, limit) : eventsAfter(threadId, afterSeq, limit)),
  ...extra,
});

test("the background pass reads GitHub through the host's gh, and the Contributors handler only reads what it stored", async () => {
  const world = worldWith({
    pluginRpc: discordRpc(),
    github: (call) => ({ code: 0, stdout: githubReply(call.input.repo, [ghPrNode(41, "avery-lane"), ghPrNode(43, "Owner-Me")]), stderr: "", durationMs: 300, timedOut: false }),
  });
  const { harness, hostCalls, githubCalls } = await start({ githubRepos: "example/factory" }, {}, world);
  await refreshOnce(harness);
  assert.equal(githubCalls.length, 1);
  assert.equal(githubCalls[0].input.repo, "example/factory");
  assert.match(githubCalls[0].input.since, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(githubCalls[0].hostId, "host_mbp");

  const view = await harness.callRpc("contributors_list", null);
  assert.equal(githubCalls.length, 1, "the handler made no GitHub call");
  assert.equal(view.github.state, "ok");
  assert.deepEqual(view.github.repos, ["example/factory"]);
  assert.equal(view.github.windowDays, 30);
  assert.equal(view.openPrLimit, 5);
  assert.equal(view.discord.state, "ok");
  const ids = view.people.map((person) => person.id).sort();
  assert.deepEqual(ids, ["avery-lane", "discord:100000000000004321"], "the owner (gh's viewer, with no owner setting) is left out");
  assert.deepEqual(view.owner, { logins: ["owner-me"], from: "gh" });
  const avery = view.people.find((person) => person.id === "avery-lane");
  assert.equal(avery.name, "Avery Lane");
  assert.deepEqual(avery.prs.map((entry) => [entry.number, entry.run?.rootId ?? null]), [[41, "thr_root000001"]]);
  assert.equal(avery.threads[0].run.rootId, "thr_root000001");
  assert.equal(view.people.find((person) => person.githubLogin === null).name, "Discord user 4321");

  const { runs } = await harness.callRpc("runs_list", null);
  const root = runs.find((run) => run.rootId === "thr_root000001");
  assert.deepEqual(root.requestedBy, { name: "Avery Lane", githubLogin: "avery-lane", discordId: "100000000000001001", via: "discord" });
  assertReadOnly(harness, hostCalls, githubCalls);
});

test("a failed gh read shows GitHub as unavailable with its reason, never as no activity", async () => {
  const { harness, hostCalls, githubCalls } = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: discordRpc() }));
  await refreshOnce(harness);
  const view = await harness.callRpc("contributors_list", null);
  assert.equal(view.github.state, "unavailable");
  assert.equal(view.github.reason, "gh is not signed in to GitHub on the machine that reads it");
  const avery = view.people.find((person) => person.id === "avery-lane");
  assert.equal(avery.openPrs, null);
  const { sources } = await harness.callRpc("runs_list", null);
  assert.deepEqual(sources.unavailable, [], "the Runs page's sources are unchanged");
  assertReadOnly(harness, hostCalls, githubCalls);
});

test("what gh or GitHub printed never reaches Contributors: a failure is one of four fixed reasons, the detail goes to the log", async () => {
  const marker = "MARKER-7f3a";
  for (const github of [
    () => ({ code: 1, stdout: "", stderr: `${marker} fatal: something broke`, durationMs: 1, timedOut: false }),
    () => ghOk(JSON.stringify({ errors: [{ message: `Could not resolve ${marker}` }] })),
    () => { throw new Error(`host worker said ${marker}`); },
  ]) {
    const { harness } = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: discordRpc(), github }));
    await refreshOnce(harness);
    const view = await harness.callRpc("contributors_list", null);
    assert.equal(view.github.state, "unavailable");
    assert.equal(view.github.reason, "The GitHub read failed; the plugin log has the detail");
    assert.ok(!JSON.stringify(view).includes(marker), "no raw text in the RPC");
  }
  const discordThrows = (input) => {
    if (input.pluginId === "discord-notifications") throw new Error(`store said ${marker}`);
    return pluginRpc(input);
  };
  const { harness } = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: discordThrows, plugins: [{ id: "discord-notifications", status: "running" }] }));
  await refreshOnce(harness);
  const view = await harness.callRpc("contributors_list", null);
  assert.equal(view.discord.state, "unavailable");
  assert.equal(view.discord.reason, "The Discord plugin did not answer");
  assert.ok(!JSON.stringify(view).includes(marker));
});

test("a GitHub read that never answers holds up neither the Runs index nor a cold Runs view", async () => {
  const { harness, githubCalls } = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: discordRpc(), github: () => new Promise(() => {}) }));
  await indexOnce(harness);
  const { runs, sources } = await harness.callRpc("runs_list", null);
  assert.ok(sources.indexedAt !== null);
  assert.ok(runs.some((run) => run.rootId === "thr_root000001"));
  assert.ok(githubCalls.length <= 1);
  const view = await harness.callRpc("contributors_list", null);
  assert.notEqual(view.github.state, "ok");
});

test("the owner setting names whose work is left out; gh's signed-in account is used only when it is empty", async () => {
  const github = (call) => ghOk(githubReply(call.input.repo, [ghPrNode(41, "avery-lane"), ghPrNode(43, "Peter-Kim"), ghPrNode(44, "service-bot")], [], "service-bot"));
  const { harness } = await start({ githubRepos: "example/factory", ownerGithubLogins: "Peter-Kim" }, {}, worldWith({ pluginRpc: discordRpc(), github }));
  await refreshOnce(harness);
  const view = await harness.callRpc("contributors_list", null);
  assert.deepEqual(view.owner, { logins: ["peter-kim"], from: "setting" });
  assert.ok(!view.people.some((person) => person.id === "peter-kim"));
  assert.ok(view.people.some((person) => person.id === "service-bot"), "gh's account is someone else's work here");
});

test("Discord's requests reading while its run authors do not reads as partly unavailable, and a run Discord started has an unknown requester", async () => {
  const world = worldWith({
    threads: [...THREADS, bbThread("thr_discord01", { title: "Add CSV export", originPluginId: "discord-notifications", createdAt: now - HOUR })],
    pluginRpc: discordRpc({ authors: { available: false, reason: "The intake store is locked" } }),
    github: (call) => ghOk(githubReply(call.input.repo, [ghPrNode(41, "avery-lane")])),
  });
  const { harness } = await start({ githubRepos: "example/factory" }, {}, world);
  await refreshOnce(harness);
  const view = await harness.callRpc("contributors_list", null);
  assert.equal(view.discord.state, "partial");
  assert.match(view.discord.reason, /The intake store is locked/);
  assert.equal(view.people.find((person) => person.id === "avery-lane").threads.length, 1, "the requests still show");
  const { runs } = await harness.callRpc("runs_list", null);
  assert.deepEqual(runs.find((run) => run.rootId === "thr_discord01").requestedBy, { name: null, githubLogin: null, via: "discord" });
  assert.equal(runs.find((run) => run.rootId === "thr_root000001").requestedBy, null);
});

test("each pull request a local run's threads made links to the run; none is marked Summary missing", async () => {
  const prsBoth = (input) => {
    if (`${input.pluginId}.${input.method}` !== "bb--github-pr-status.pullRequests") return discordRpc()(input);
    return Object.fromEntries(input.input.keys.map((id) => {
      if (id === "env_thr_root000001") return [id, { outcome: "available", pullRequest: { number: 41, title: "Factory views", url: "https://github.com/example/factory/pull/41", state: "open", inMergeQueue: false } }];
      if (id === "env_thr_child00001") return [id, { outcome: "available", pullRequest: { number: 42, title: "Run index", url: "https://github.com/example/factory/pull/42", state: "open", inMergeQueue: false } }];
      return [id, { outcome: "none" }];
    }));
  };
  const github = (call) => ghOk(githubReply(call.input.repo, [ghPrNode(41, "avery-lane"), ghPrNode(42, "avery-lane")]));
  const { harness } = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: prsBoth, github }));
  await refreshOnce(harness);
  const avery = (await harness.callRpc("contributors_list", null)).people.find((person) => person.id === "avery-lane");
  assert.deepEqual(avery.prs.map((pr) => [pr.number, pr.summary, pr.run?.rootId]).sort(), [[41, "run", "thr_root000001"], [42, "run", "thr_root000001"]]);
});

test("with no repositories set, GitHub is read for the repositories the runs' pull requests live in", async () => {
  const world = worldWith({ github: (call) => ({ code: 0, stdout: githubReply(call.input.repo, []), stderr: "", durationMs: 1, timedOut: false }) });
  const { harness, githubCalls } = await start({}, {}, world);
  await refreshOnce(harness);
  assert.deepEqual(githubCalls.map((call) => call.input.repo), ["example/factory"]);
  const view = await harness.callRpc("contributors_list", null);
  assert.deepEqual(view.github.repos, ["example/factory"]);
});

test("the Discord plugin answering available: false, failing or not running reads as unavailable, never as empty", async () => {
  const off = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: discordRpc({ threads: { available: false, reason: "The bot is off" }, authors: { available: false, reason: "The bot is off" } }) }));
  await refreshOnce(off.harness);
  const offView = await off.harness.callRpc("contributors_list", null);
  assert.equal(offView.discord.state, "unavailable");
  assert.equal(offView.discord.reason, "The bot is off");

  const missing = await start({ githubRepos: "example/factory" }, {}, worldWith({ plugins: [{ id: "bb--github-pr-status", status: "running" }] }));
  await refreshOnce(missing.harness);
  const missingView = await missing.harness.callRpc("contributors_list", null);
  assert.equal(missingView.discord.state, "unavailable");
  assert.match(missingView.discord.reason, /not running/);
  assert.ok(!missing.harness.sdk.callsTo("plugins.callRpc").some(([input]) => input.pluginId === "discord-notifications"));

  const broken = await start({ githubRepos: "example/factory" }, {}, worldWith({}));
  await refreshOnce(broken.harness);
  const brokenView = await broken.harness.callRpc("contributors_list", null);
  assert.equal(brokenView.discord.state, "unavailable");
});

test("the run summary carries the root thread's branch", async () => {
  const threads = THREADS.map((entry) => (entry.id === "thr_root000001" ? { ...entry, environmentBranchName: "feat/NM-3430-views" } : entry));
  const { harness } = await start({}, {}, worldWith({ threads }));
  await refreshOnce(harness);
  const { runs } = await harness.callRpc("runs_list", null);
  assert.equal(runs.find((run) => run.rootId === "thr_root000001").branch, "feat/NM-3430-views");
  assert.equal(runs.find((run) => run.rootId === "thr_failed0001").branch, null);
});

// ---------- a contributor's GitHub-only pull request (NM-3732) ----------

const DETAIL_HEAD = "a".repeat(40);
function detailStdout(number, extra = {}) {
  const receipt = ["<!-- npi-verification-receipt -->", "## Verification receipt", "", "- Status: **satisfied**", `- Verified HEAD: \`${DETAIL_HEAD}\``, `- Receipt: \`${"c".repeat(64)}\``].join("\n");
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          number,
          url: `https://github.com/example/factory/pull/${number}`,
          headRefOid: DETAIL_HEAD,
          body: "![Screen](https://github.com/user-attachments/assets/screen-1)",
          commits: { nodes: [{ commit: { oid: DETAIL_HEAD, statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/example/factory/actions/runs/1", completedAt: GH_NOW }] } } } }] },
          comments: { totalCount: 1, nodes: [{ url: `https://github.com/example/factory/pull/${number}#issuecomment-1`, createdAt: GH_NOW, updatedAt: GH_NOW, author: { __typename: "User", login: "jordan-reyes" }, body: receipt }] },
          ...extra,
        },
      },
    },
  });
}

test("the background pass reads detail only for open GitHub-only pull requests by contributors, and the detail handler only reads what it stored", async () => {
  const world = worldWith({
    pluginRpc: discordRpc(),
    github: (call) => ghOk(githubReply(call.input.repo, [ghPrNode(41, "avery-lane"), ghPrNode(43, "Owner-Me"), ghPrNode(44, "jordan-reyes", { isDraft: true, headRefOid: DETAIL_HEAD }), ghPrNode(45, "jordan-reyes", { state: "MERGED" })])),
    githubDetail: (call) => ghOk(detailStdout(call.input.number)),
  });
  const { harness, hostCalls, githubCalls } = await start({ githubRepos: "example/factory" }, {}, world);
  await refreshOnce(harness);
  const detailCalls = githubCalls.filter((call) => call.method === "github_pr_detail");
  assert.deepEqual(detailCalls.map((call) => [call.input.repo, call.input.number]), [["example/factory", 44]], "not #41 (a run here made it), #43 (yours) or #45 (merged)");
  assert.equal(detailCalls[0].hostId, "host_mbp");

  const before = githubCalls.length;
  const view = await harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "example/factory", number: 44 });
  await harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "example/factory", number: 45 });
  await harness.callRpc("contributors_list", null);
  assert.equal(githubCalls.length, before, "no handler calls GitHub");
  assert.equal(view.pr.state, "draft");
  assert.equal(view.pr.headSha, DETAIL_HEAD);
  assert.equal(view.person.id, "jordan-reyes");
  assert.equal(view.detail.headSha, DETAIL_HEAD);
  assert.deepEqual(view.detail.checks.map((check) => [check.name, check.outcome, check.url]), [["unit", "passing", "https://github.com/example/factory/actions/runs/1"]]);
  assert.deepEqual(view.detail.receipts.map((receipt) => [receipt.source, receipt.head, receipt.status]), [["contributor", "current", "satisfied"]]);
  assert.deepEqual(view.detail.screenshots.map((shot) => shot.url), ["https://github.com/user-attachments/assets/screen-1"]);
  assert.equal(view.github.state, "ok");

  const merged = await harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "example/factory", number: 45 });
  assert.equal(merged.detail, null);
  assert.match(merged.detailNote, /open pull requests/);
  const absent = await harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "example/factory", number: 999 });
  assert.equal(absent.pr, null);
  await assert.rejects(harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "../etc", number: 1 }));
  await assert.rejects(harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "example/factory", number: 0 }));
  assertReadOnly(harness, hostCalls, githubCalls);
  await harness.dispose();
});

test("a failed detail read leaves GitHub answering and says why with a fixed reason; GitHub's text goes to the log only", async () => {
  const marker = "MARKER-9d1c";
  const world = worldWith({
    pluginRpc: discordRpc(),
    github: (call) => ghOk(githubReply(call.input.repo, [ghPrNode(44, "jordan-reyes", { isDraft: true })])),
    githubDetail: () => ghOk(JSON.stringify({ errors: [{ message: `Could not resolve ${marker}` }] })),
  });
  const { harness } = await start({ githubRepos: "example/factory" }, {}, world);
  await refreshOnce(harness);
  const list = await harness.callRpc("contributors_list", null);
  assert.equal(list.github.state, "ok", "one pull request's detail failing is not GitHub failing");
  const view = await harness.callRpc("contributor_pr", { personId: "jordan-reyes", repo: "example/factory", number: 44 });
  assert.equal(view.detail, null);
  assert.equal(view.detailNote, "The GitHub read failed; the plugin log has the detail");
  assert.ok(!JSON.stringify(view).includes(marker));
  await harness.dispose();
});

test("workload_get counts each named person's open runs and pull requests from what the service stored, and names what it could not read", async () => {
  const world = worldWith({
    pluginRpc: discordRpc(),
    github: (call) => ghOk(githubReply(call.input.repo, [ghPrNode(41, "avery-lane"), ghPrNode(44, "avery-lane", { isDraft: true }), ghPrNode(43, "Owner-Me")])),
  });
  const { harness, githubCalls } = await start({ githubRepos: "example/factory" }, {}, world);
  await refreshOnce(harness);
  const calls = githubCalls.length;
  const people = [
    { id: "100000000000000009", name: "Owner", githubLogin: null, owner: true },
    { id: "100000000000001001", name: "Avery Lane", githubLogin: "avery-lane", owner: false },
    { id: "100000000000002002", name: "Sam", githubLogin: "sam", owner: false },
  ];
  const view = await harness.callRpc("workload_get", { people });
  assert.equal(githubCalls.length, calls, "the handler made no GitHub call");
  const [owner, avery, sam] = view.people;
  const { runs } = await harness.callRpc("runs_list", null);
  assert.deepEqual(runs.find((run) => run.rootId === "thr_root000001").requestedBy, { name: "Avery Lane", githubLogin: "avery-lane", discordId: "100000000000001001", via: "discord" });
  // thr_root000001 is Avery's from Discord; the owner keeps what they started in BB.
  assert.equal(avery.runs.seen, "here");
  assert.deepEqual(avery.runs.items.map((run) => run.rootId), ["thr_root000001"]);
  assert.deepEqual([avery.prs.ready, avery.prs.draft], [1, 1]);
  assert.equal(owner.runs.seen, "all");
  assert.ok(!owner.runs.items.some((run) => run.rootId === "thr_root000001"));
  assert.deepEqual(owner.prs.items.map((pr) => pr.number), [43], "the owner's pull requests by gh's login");
  assert.equal(sam.runs.seen, "not-visible");
  assert.deepEqual([sam.prs.ready, sam.prs.draft], [0, 0]);
  await assert.rejects(harness.callRpc("workload_get", { people: [{ ...people[0], id: "x" }] }));

  const down = await start({ githubRepos: "example/factory" }, {}, worldWith({ pluginRpc: discordRpc({ threads: { available: false, reason: "The bot is off" } }) }));
  await refreshOnce(down.harness);
  const unknown = await down.harness.callRpc("workload_get", { people });
  assert.ok(unknown.unavailable.includes("Who asked for Discord's runs"));
  assert.ok(unknown.unavailable.some((name) => name.startsWith("GitHub")));
  assert.deepEqual(unknown.people.map((person) => [person.runs.open, person.prs.ready]), [[null, null], [null, null], [null, null]]);
});
