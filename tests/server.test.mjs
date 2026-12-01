// The real server.ts on the SDK's fake plugin host: an index pass, the four
// RPC methods, the incremental event cursor, the metrics command, and the
// read-only guarantee (every SDK and plugin call it makes is a read).
import "./resolve.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";

const { createFactoryPlugin, createPacer, DEFAULT_TUNING } = await import("../server.ts");
const FAST = { requestGapMs: 0, minPassGapMs: 60_000, passIntervalMs: 60_000 };

const HOUR = 60 * 60_000;
const MIN = 60_000;
const now = Date.now();
const at = (msAgo) => new Date(now - msAgo).toISOString();
const METRICS = readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8");

/** The only SDK paths a read-only plugin may call. */
const SDK_READS = new Set(["threads.list", "threads.events.list", "projects.list", "projects.get", "hosts.list", "plugins.callRpc"]);
/** The only other-plugin RPC methods it may call; all of them read. */
const PLUGIN_READS = new Set([
  "bots-sidebar.bots_list",
  "trail.trail_view",
  "bb--github-pr-status.pullRequests",
  "tasks.listProjects",
  "tasks.listLabels",
  "tasks.listTasks",
  "tasks.getTask",
  "tasks.getTaskByKey",
  "tasks.listAttachments",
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

const TASKS = [
  { id: "task_3430", key: "NM-3430", title: "Build Factory views", status: "in_progress", parentTaskId: null, createdAt: at(3 * HOUR), updatedAt: at(HOUR), labelIds: [] },
  { id: "task_3500", key: "NM-3500", title: "Fix the login copy", status: "in_progress", parentTaskId: null, createdAt: at(5 * HOUR), updatedAt: at(HOUR), labelIds: ["lbl_blocked"] },
];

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
    case "tasks.listProjects":
      return { projects: [{ id: "tproj_nm", prefix: "NM" }] };
    case "tasks.listLabels":
      return { labels: [{ id: "lbl_decision", name: "decision" }, { id: "lbl_blocked", name: "blocked" }] };
    case "tasks.listTasks":
      return { tasks: TASKS.filter((task) => (input.labelIds ?? []).every((label) => task.labelIds.includes(label))), nextCursor: null };
    case "tasks.getTaskByKey":
      return { task: TASKS.find((task) => task.key === input.taskKey) ?? null };
    case "tasks.getTask":
      return { task: TASKS.find((task) => task.id === input.taskId) ?? null };
    case "tasks.listAttachments":
      return { attachments: [] };
    default:
      throw new Error(`unexpected plugin RPC ${key}`);
  }
}

async function start(settings = {}, tuning = {}, world = { threads: THREADS, events: (threadId, afterSeq, limit) => eventsAfter(threadId, afterSeq, limit) }) {
  const hostCalls = [];
  const fake = createFakePluginHost({
    pluginId: "factory-views",
    settings,
    sdk: {
      threads: {
        list: async ({ archived }) => (archived ? [] : world.threads),
        events: { list: async ({ threadId, afterSeq, limit }) => world.events(threadId, afterSeq, limit) },
      },
      projects: {
        list: async () => [{ id: "proj_npi", name: "npi-manager" }],
        get: async () => ({ id: "proj_npi", name: "npi-manager", sources: [{ hostId: "host_mbp", path: "/work/npi-manager" }] }),
      },
      hosts: { list: async () => [{ id: "host_mbp", name: "MacBook Pro" }] },
      plugins: { callRpc: async (input) => pluginRpc(input) },
    },
    experimental_callHostRpc: async (call) => {
      hostCalls.push(call);
      return { code: 0, stdout: METRICS, stderr: "", durationMs: 1200, truncated: false, timedOut: false };
    },
  });
  await createFactoryPlugin({ ...FAST, ...tuning })(fake.bb);
  return { ...fake, hostCalls };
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

function assertReadOnly(harness, hostCalls) {
  for (const call of harness.sdk.calls) {
    assert.ok(SDK_READS.has(call.path), `wrote through bb.sdk.${call.path}`);
    if (call.path === "plugins.callRpc") {
      const { pluginId, method } = call.args[0];
      assert.ok(PLUGIN_READS.has(`${pluginId}.${method}`), `called ${pluginId}.${method}`);
    }
  }
  assert.equal(harness.pendingInteractions.length, 0, "asked Peter a question");
  for (const call of hostCalls) assert.equal(call.method, "run_command");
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
  assert.equal(root.starter.kind, "peter");
  assert.equal(root.status, "waiting");
  assert.equal(root.taskKey, "NM-3430");
  assert.equal(root.pr?.number, 41);
  assert.equal(root.projectName, "npi-manager");
  assert.equal(root.hostLabel, "MacBook Pro");

  const deskRun = runs.find((run) => run.rootId === "thr_deskrun001");
  assert.equal(deskRun.starter.kind, "desk");
  assert.equal(deskRun.starter.label, "Chief desk");
  assert.equal(deskRun.status, "blocked");

  assert.equal(runs.find((run) => run.rootId === "thr_failed0001").status, "failed");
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
  const firstReads = harness.sdk.callsTo("threads.events.list").length;
  assert.ok(firstReads >= 6);

  // Only the running thread is read again, and only past its last sequence.
  EVENTS.thr_child00001.push(completed(5 * MIN));
  await indexOnce(harness);
  const again = harness.sdk.callsTo("threads.events.list").slice(firstReads).map(([input]) => input);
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
  const view = await harness.callRpc("dashboard_refresh", { projectId: "proj_npi" });
  assert.equal(view.command, command);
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

test("project commands must name BB projects", async () => {
  const { harness } = await start();
  await assert.rejects(harness.setSettings({ projectCommands: '[{"project": "npi", "metrics": "true"}]' }));
  await assert.rejects(harness.setSettings({ projectCommands: '[{"project": "proj_npi", "deploy": "./ship"}]' }));
  await harness.setSettings({ projectCommands: '[{"project": "proj_npi", "verification": "node scripts/verification.mjs"}]' });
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
  const first = harness.sdk.callsTo("threads.events.list").map(([input]) => input);
  assert.equal(first.length, 10, "one pass reads at most its page budget");
  assert.deepEqual(
    first.map((input) => input.threadId),
    ["thr_longthread", "thr_longthread", "thr_longthread", ...many.slice(0, 7).map((thread) => thread.id)],
    "newest threads first; the long thread is read across pages",
  );
  assert.deepEqual(first.slice(0, 3).map((input) => input.afterSeq), ["0", "100", "200"]);
  assert.equal((await harness.callRpc("runs_list", null)).sources.pendingThreads, 33);

  await indexOnce(harness);
  const second = harness.sdk.callsTo("threads.events.list").slice(10).map(([input]) => input.threadId);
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
  assert.deepEqual(harness.sdk.callsTo("threads.events.list").map(([input]) => input.afterSeq), ["0", "100", "200"]);
  assert.equal((await harness.callRpc("runs_list", null)).sources.pendingThreads, 0);
  await harness.dispose();
});

test("requests are paced; the defaults keep a backfill to a few requests a second", async () => {
  const pace = createPacer(25);
  const started = Date.now();
  for (let index = 0; index < 5; index += 1) await pace();
  assert.ok(Date.now() - started >= 95, "five calls take at least four gaps");
  assert.ok(1000 / DEFAULT_TUNING.requestGapMs <= 4);
  assert.ok(DEFAULT_TUNING.eventPagesPerPass * DEFAULT_TUNING.requestGapMs <= 60_000, "a pass's event reads finish within a minute");
  assert.ok(DEFAULT_TUNING.minPassGapMs >= 20_000);
});
