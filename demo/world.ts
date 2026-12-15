// A synthetic BB for the demo: fifteen runs and a standing merge queue
// coordinator with three weeks of work items, on two machines, written as the
// raw thread events BB records. They go through the plugin's own slimEvent,
// deriveActivity, buildIndex, listRuns and runDetail, so the demo shows what
// the plugin computes, not hand-made view data. Every name, key and number
// here is made up. The check-ins' task facts (decisions, in-progress tasks,
// status changes, wake gates) are made up the same way and joined to the
// index by the service's own buildCheckIns.
import metricsFixture from "../src/fixtures/metrics-v1.json";
import engineeringFixture from "../src/fixtures/engineering-v1.json";
import { METRICS_COMMAND_EXAMPLE } from "../src/metrics";
import { ENGINEERING_COMMAND_EXAMPLE } from "../src/engineering";
import { buildCheckIns, type TaskFacts } from "../src/checkin-facts";
import type { CheckIns, WorkloadPersonIn, WorkloadView, ContributorPrView, ContributorsView, DashboardView, EngineeringView, PrRef, RunDetail, RunSummary, SourceHealth } from "../src/contract";
import { buildContributors, type DiscordThreadIn, type GithubFacts } from "../src/contributors";
import { buildWorkload } from "../src/workload";
import { GITHUB_FAILURES, parseGithubDetail } from "../src/github";
import { RECEIPT_MARKER, buildContributorPr, type PrDetailEntry } from "../src/pr-detail";
import { deriveActivity, slimEvent, type RawEvent } from "../src/events";
import { EVENT_WINDOW, conversationPage, type StoredReply } from "../src/messages";
import type { SlimEvent, ThreadActivity, ThreadFacts, VerificationRow } from "../src/model";
import { isWorking, type Desk } from "../src/runs";
import { buildIndex, listRuns, prRuns, runDetail, type OpenDecision, type PageView, type TrailFacts } from "../src/view";
import type { DecisionTask } from "../src/waits";

const MIN = 60_000;
export const NOW = Math.floor(Date.now() / MIN) * MIN;
const ago = (minutes: number) => NOW - minutes * MIN;

type Model = { providerId: string; model: string; reasoning: string; permission: string };
const OPUS: Model = { providerId: "claude-code", model: "claude-opus-5-5", reasoning: "xhigh", permission: "full" };
const SONNET: Model = { providerId: "claude-code", model: "claude-sonnet-5-5", reasoning: "high", permission: "auto" };
const SOL: Model = { providerId: "codex", model: "gpt-6.2-sol", reasoning: "high", permission: "accept-edits" };

const threads: ThreadFacts[] = [];
const events = new Map<string, RawEvent[]>();
const models = new Map<string, Model>();
/** Each turn's closing reply, by the sequence of the event that ended it, as the service stores them. */
const replies = new Map<string, Map<number, StoredReply>>();
let seq = 0;

function thread(id: string, facts: Partial<ThreadFacts> & { title: string; createdAt: number }, model: Model = OPUS): string {
  threads.push({
    id,
    parentId: null,
    projectId: "proj_npi",
    environmentId: `env_${id}`,
    providerId: model.providerId,
    status: "idle",
    updatedAt: facts.createdAt,
    archivedAt: null,
    originPluginId: null,
    branch: null,
    hostId: "host_mini",
    hasPendingInteraction: false,
    ...facts,
  });
  models.set(id, model);
  events.set(id, []);
  replies.set(id, new Map());
  return id;
}

type From = "you" | "agent" | "bb" | "automation";
/** One turn: the request, its start and (unless still running) its end, plus its closing reply. */
function turn(id: string, from: From, start: number, end: number | null, prompt: string, reply: string, outcome = "completed", error: string | null = null) {
  const model = models.get(id)!;
  const list = events.get(id)!;
  const text = from === "automation" ? `[bb automation nightly-deps] ${prompt}` : prompt;
  list.push({
    seq: ++seq,
    type: "client/turn/requested",
    createdAt: ago(start),
    data: { initiator: from === "agent" ? "agent" : from === "bb" ? "system" : "user", source: "tell", input: [{ type: "text", text }], execution: { model: model.model, reasoningLevel: model.reasoning, permissionMode: model.permission } },
  });
  list.push({ seq: ++seq, type: "turn/started", createdAt: ago(start) + 5_000, data: {} });
  if (end !== null) {
    list.push({ seq: ++seq, type: "turn/completed", createdAt: ago(end), data: error === null ? { status: outcome } : { status: outcome, error: { message: error } } });
    replies.get(id)!.set(seq, reply === "" ? { at: 0, text: null } : { at: ago(end) - 20_000, text: reply });
  }
  const facts = threads.find((entry) => entry.id === id)!;
  facts.updatedAt = Math.max(facts.updatedAt, end === null ? NOW : ago(end));
}
function question(id: string, asked: number, answered: number | null, prompt: string) {
  const list = events.get(id)!;
  const interaction = (status: string) => ({ id: `int_${id}_${asked}`, status, payload: { kind: "user_question", questions: [{ prompt }] } });
  list.push({ seq: ++seq, type: "system/interaction/lifecycle", createdAt: ago(asked), data: { interaction: interaction("pending") } });
  if (answered !== null) list.push({ seq: ++seq, type: "system/interaction/lifecycle", createdAt: ago(answered), data: { interaction: interaction("resolved") } });
}
function usageLimit(id: string, at: number, until: number) {
  events.get(id)!.push({
    seq: ++seq,
    type: "provider/error",
    createdAt: ago(at),
    data: { detail: `Request rejected (429) · No pooled account is eligible. The next one is available at ${new Date(ago(until)).toISOString()}.`, errorInfo: { category: "rate-limit", httpStatusCode: 429 } },
  });
}

// ---------- desks ----------

const desks = new Map<string, Desk>();
for (const [id, botName] of [
  ["thr_chiefdesk0", "Chief"],
  ["thr_mergedesk0", "Merge"],
] as const) {
  thread(id, { title: botName, createdAt: ago(60 * 24 * 9) });
  desks.set(id, { threadId: id, botName });
}

// ---------- A: the featured run, running in Qualify and merge ----------

const A = thread("thr_a3412lead0", { title: "NM-3412: Unify supplier import errors", createdAt: ago(301), branch: "peter/NM-3412-supplier-import-errors" });
const Abuild = thread("thr_a3412build", { parentId: A, title: "Build: supplier import error mapping", createdAt: ago(290) }, SOL);
const Acopy = thread("thr_a3412copy0", { parentId: A, title: "Build: import error toast copy", createdAt: ago(289) }, SONNET);
const Areview = thread("thr_a3412revw0", { parentId: A, title: "Review the NM-3412 diff", createdAt: ago(166) });
const Aqual = thread("thr_a3412qual0", { parentId: A, title: "Qualify and merge NM-3412", createdAt: ago(121), status: "active" });
turn(A, "you", 300, 291, "Plan NM-3412. Supplier CSV imports fail with four different error shapes; make them one. Dispatch builders.", "Planned three slices. Spawned a builder for the error mapping and one for the toast copy.");
turn(Abuild, "agent", 289, 247, "Map every supplier import failure to one ImportError shape with a row number and a fix hint.", "Mapped parse, schema, duplicate and permission failures. 14 files changed.");
turn(Acopy, "agent", 288, 263, "Write the toast and inline copy for the new import errors.", "Wrote copy for four error kinds, with one fix per message.");
turn(Abuild, "agent", 245, 229, "Cover the duplicate-row path with targeted tests.", "Added 9 targeted tests; all pass.");
turn(A, "bb", 226, 221, "Both builders finished.", "");
question(A, 221, 172, "Should a duplicate row (409) warn and skip, or fail the whole import?");
turn(A, "you", 172, 166, "Warn and skip, and list the skipped rows in the summary.", "Sent the decision to the builder and spawned a reviewer.");
turn(Areview, "agent", 165, 141, "Review the NM-3412 diff against the acceptance criteria.", "Two findings: the skipped-row list is unbounded, and one hint names the wrong column.");
turn(Abuild, "agent", 138, 121, "Fix the two review findings.", "Capped the skipped-row list at 50 with a count, fixed the hint.\n\nBoth findings are fixed in 3f9c2e1:\n- The skipped-row list stops at 50 rows and says how many more were skipped.\n- The fix hint for a duplicate row now names the column that clashed.\n\nTargeted tests: 11 pass. Ready for another review.");
turn(Aqual, "agent", 120, 64, "Qualify NM-3412: run the verification receipt and open the PR.", "Receipt passed on 9d03e7a after one targeted-test failure. Opened PR #2871.");
turn(A, "bb", 62, 58, "Qualifier finished; main moved.", "Asked the qualifier to rebase and re-run verification.");
turn(Aqual, "agent", 57, null, "Rebase onto main and re-run verification.", "");

// ---------- B: waiting on a decision task ----------

const B = thread("thr_b3430lead0", { title: "NM-3430: Factory views for BB", createdAt: ago(560), projectId: "proj_bbf", hostId: "host_mbp", branch: "peter/NM-3430-factory-views" });
const Bbuild = thread("thr_b3430build", { parentId: B, title: "Build the run index and the three pages", createdAt: ago(540), projectId: "proj_bbf", hostId: "host_mbp" });
const Breview = thread("thr_b3430revw0", { parentId: B, title: "Review the Factory views diff", createdAt: ago(150), projectId: "proj_bbf", hostId: "host_mbp" });
turn(B, "you", 559, 548, "Build FV-1: Runs, the run page and the dashboard, read-only.", "Fit check passed. Spawned a builder.");
turn(Bbuild, "agent", 540, 372, "Build the run index, its tests and the three pages.", "51 tests pass; typecheck and plugin build pass.");
turn(Bbuild, "agent", 360, 214, "Build the demo and the dashboard charts.", "Demo attached to the task.");
turn(Breview, "agent", 149, 118, "Review the Factory views diff.", "No blocking findings.");
turn(B, "agent", 110, 96, "Open the publishing decision for Peter.", "Opened NM-3456.");

// ---------- C: waiting on a Trail gate, started by the Merge desk ----------

const C = thread("thr_c3398lead0", { parentId: "thr_mergedesk0", title: "NM-3398: Deploy pricing migration 0142", createdAt: ago(205) });
turn(C, "agent", 204, 151, "Deploy migration 0142 (pricing tiers) through the deploy workflow.", "Classified as additive. Preflight passed.");
turn(C, "agent", 149, 61, "Run the deploy preflight and the dry run.", "Dry run clean on a production snapshot. Gate opened.");

// ---------- D: running in Build, after a usage limit ----------

const D = thread("thr_d3420lead0", { title: "NM-3420: Vendor scorecard page", createdAt: ago(250), hostId: "host_mbp" });
const Dtable = thread("thr_d3420table", { parentId: D, title: "Build: scorecard table and filters", createdAt: ago(236), hostId: "host_mbp", status: "active" }, SOL);
const Dapi = thread("thr_d3420api00", { parentId: D, title: "Build: scorecard API route", createdAt: ago(235), hostId: "host_mbp" });
turn(D, "you", 249, 238, "Build the vendor scorecard page from the NM-3420 design.", "Spawned two builders.");
turn(Dapi, "agent", 235, 183, "Add GET /api/vendors/:id/scorecard.", "Route and tests done.");
turn(Dtable, "agent", 236, 142, "Build the scorecard table, filters and empty state.", "Table and filters done; empty state next.");
usageLimit(Dtable, 141, 94);
turn(Dtable, "bb", 94, null, "Resume after the usage limit.", "");

// ---------- E: an automation, running ----------

const E = thread("thr_e0000auto0", { title: "Nightly dependency audit", createdAt: ago(36), originPluginId: "automations", status: "active" }, SONNET);
turn(E, "automation", 35, null, "Audit outdated and vulnerable dependencies and open one PR per fix.", "");

// ---------- F: blocked ----------

const F = thread("thr_f3377lead0", { title: "NM-3377: Supplier SSO with Okta", createdAt: ago(60 * 22) });
const Fbuild = thread("thr_f3377build", { parentId: F, title: "Build: Okta SAML handshake", createdAt: ago(60 * 22 - 8) }, SOL);
turn(F, "you", 60 * 22, 60 * 22 - 7, "Start NM-3377.", "Spawned a builder.");
turn(Fbuild, "agent", 60 * 22 - 8, 60 * 20, "Implement the SAML handshake against the Okta sandbox.", "Blocked: the sandbox tenant needs an admin to approve the app.");

// ---------- G: failed, started by the Chief desk ----------

const G = thread("thr_g0000fail0", { parentId: "thr_chiefdesk0", title: "Rebuild the verification cache", createdAt: ago(470), status: "error" });
turn(G, "agent", 469, 452, "Rebuild the verification cache after the lease change.", "The cache rebuild stopped: disk full on the Mac mini.", "failed", "ENOSPC: no space left on device, write '/Users/peterkim/.cache/npi-manager/verify.db'");

// ---------- O: working, but nothing new for more than a day ----------

const O = thread("thr_o3352lead0", { title: "NM-3352: Reconcile supplier invoices", createdAt: ago(60 * 31), status: "active" });
turn(O, "you", 60 * 31, null, "Reconcile the October supplier invoices against receipts.", "");

// ---------- P: failed this morning, running again ----------

const P = thread("thr_p3366lead0", { title: "NM-3366: Round prices to the cent", createdAt: ago(60 * 7), status: "active" });
turn(P, "you", 60 * 7, 60 * 6, "Round supplier prices to the cent before they reach the ledger.", "The pricing migration failed on a lock timeout.", "failed", "Lock timeout on price_tiers after 30s");
turn(P, "you", 50, null, "Try the migration again with a longer lock timeout.", "");

// ---------- H–M: complete ----------

const H = thread("thr_h3401lead0", { title: "NM-3401: Fix the login copy", createdAt: ago(60 * 7), hostId: "host_mbp" });
const Hbuild = thread("thr_h3401build", { parentId: H, title: "Build: login copy", createdAt: ago(60 * 7 - 4), hostId: "host_mbp" }, SONNET);
turn(H, "you", 60 * 7, 60 * 7 - 3, "Fix the login copy from the support ticket.", "Spawned a builder.");
turn(Hbuild, "agent", 60 * 7 - 4, 60 * 7 - 31, "Change the copy and its tests.", "Done; PR #2859.");

const I = thread("thr_i3395lead0", { parentId: "thr_chiefdesk0", title: "NM-3395: Audit RLS policies on supplier tables", createdAt: ago(60 * 9) });
turn(I, "agent", 60 * 9, 60 * 8 - 10, "Audit row-level security on the supplier tables.", "No gaps; one redundant policy noted on the task.");

const J = thread("thr_j0000deck0", { title: "Weekly PR deck", createdAt: ago(60 * 26), originPluginId: "automations" }, SONNET);
turn(J, "automation", 60 * 26, 60 * 25 - 20, "Build and email the weekly PR deck.", "Deck sent.");

const K = thread("thr_k3388lead0", { parentId: "thr_mergedesk0", title: "NM-3388: Order history CSV export", createdAt: ago(190) });
turn(K, "agent", 189, 121, "Qualify NM-3388 and queue PR #2861.", "Receipt passed; PR #2861 is in the merge queue.");

const L = thread("thr_l3360lead0", { parentId: "thr_gone000000", title: "NM-3360: Backfill supplier ratings", createdAt: ago(60 * 30) });
turn(L, "agent", 60 * 30, 60 * 29 - 15, "Backfill supplier ratings from the 2025 export.", "Backfilled 4,212 ratings.");

const M = thread("thr_m0000sent0", { title: "Triage Sentry spikes from the weekend", createdAt: ago(60 * 28), hostId: "host_mbp" });
turn(M, "you", 60 * 28, 60 * 28 - 22, "Triage the weekend Sentry spikes.", "Two spikes, both from one bad deploy; already fixed by NM-3366.");

// ---------- N: a standing coordinator with three weeks of work items ----------

const N = thread("thr_n1788coord", { parentId: "thr_chiefdesk0", title: "Coordinate the merge queue (NM-1788)", createdAt: ago(60 * 24 * 21), status: "active" });
for (let hour = 21 * 24; hour >= 3; hour -= 3) turn(N, "agent", hour * 60, hour * 60 - 12, "Check the queue and start the next qualification.", "");
turn(N, "agent", 20, null, "Check the queue and start the next qualification.", "");
/** Work item starts, minutes ago: the newest four by hand, the rest spread over three weeks. */
const itemStarts = [35, 150, 420, 900, ...Array.from({ length: 20 }, (_, index) => 60 * 20 + index * 60 * 24)];
const workItems = itemStarts.map((start, index) => {
  const key = `NM-${3340 - index}`;
  const id = thread(`thr_nitem${String(index).padStart(3, "0")}`, { parentId: N, title: `Qualify PR #${2900 - index} for ${key}`, createdAt: ago(start), status: index === 0 ? "active" : index === 3 ? "error" : "idle" }, index % 3 === 0 ? SOL : OPUS);
  if (index === 0) turn(id, "agent", start - 1, null, `Qualify PR #${2900 - index} for ${key}.`, "");
  else if (index === 3) turn(id, "agent", start - 1, start - 30, `Qualify PR #${2900 - index} for ${key}.`, "The receipt failed: two RLS tests regressed.", "failed");
  else {
    turn(id, "agent", start - 1, start - 28, `Qualify PR #${2900 - index} for ${key}.`, "Receipt passed; queued for merge.");
    if (index === 1) question(id, start - 30, null, `Approve production migration 0151 for ${key}?`);
  }
  if (index % 5 === 4) {
    const reviewer = thread(`thr_nrev${String(index).padStart(3, "0")}`, { parentId: id, title: `Review PR #${2900 - index}`, createdAt: ago(start - 10) }, SONNET);
    turn(reviewer, "agent", start - 10, start - 24, `Review PR #${2900 - index}.`, "No blocking findings.");
  }
  return id;
});

// ---------- facts from other plugins ----------

const prs = new Map<string, PrRef>([
  [`env_${Aqual}`, { number: 2871, title: "Unify supplier import errors", url: "https://github.com/example/npi-manager/pull/2871", state: "open", inMergeQueue: false, updatedAt: ago(64), checks: { state: "pending", total: 14, passed: 12, failed: 0, pending: 2 } }],
  [`env_${Dtable}`, { number: 2866, title: "Vendor scorecard page", url: "https://github.com/example/npi-manager/pull/2866", state: "draft", inMergeQueue: false, updatedAt: ago(142), checks: null }],
  [`env_${Hbuild}`, { number: 2859, title: "Fix the login copy", url: "https://github.com/example/npi-manager/pull/2859", state: "merged", inMergeQueue: false, updatedAt: ago(60 * 6), checks: { state: "passing", total: 14, passed: 14, failed: 0, pending: 0 } }],
  [`env_${K}`, { number: 2861, title: "Order history CSV export", url: "https://github.com/example/npi-manager/pull/2861", state: "open", inMergeQueue: true, updatedAt: ago(121), checks: { state: "passing", total: 14, passed: 14, failed: 0, pending: 0 } }],
]);
workItems.forEach((id, index) => {
  if (index === 3) return;
  prs.set(`env_${id}`, {
    number: 2900 - index,
    title: `Qualified change ${3340 - index}`,
    url: `https://github.com/example/npi-manager/pull/${2900 - index}`,
    state: index <= 2 ? "open" : "merged",
    inMergeQueue: index === 2,
    updatedAt: ago(itemStarts[index]! - 30),
    checks: { state: "passing", total: 14, passed: 14, failed: 0, pending: 0 },
  });
});
const trail = new Map<string, TrailFacts>([
  [
    C,
    {
      needsYou: true,
      gateSummary: "Approve production migration 0142",
      steps: [
        { title: "Change", gate: false, startedAt: ago(204), endedAt: ago(151), request: null },
        { title: "Verify", gate: false, startedAt: ago(151), endedAt: ago(61), request: null },
        { title: "Ship", gate: true, startedAt: ago(61), endedAt: null, request: { summary: "Approve production migration 0142" } },
      ],
    },
  ],
]);
const openDecisions: OpenDecision[] = [{ key: "NM-3456", title: "Publish Factory views: public fork or private repo?", parentKey: "NM-3430" }];
const decisionsByRoot = new Map<string, DecisionTask[]>([[B, [{ key: "NM-3456", title: "Publish Factory views: public fork or private repo?", createdAt: ago(96), closedAt: null }]]]);

function row(session: string, sha: string, commandId: string, requirement: string, script: string, start: number, end: number | null, status: string, leaseWaitMs: number | null, superseded = false): VerificationRow {
  return {
    commandId,
    sessionId: session,
    threadId: Aqual,
    worktree: `nm-3412-${Aqual}`,
    requirement,
    script,
    headSha: sha,
    hostLabel: "Mac mini",
    startedAt: ago(start),
    finishedAt: end === null ? null : ago(end),
    status: end === null ? "running" : status,
    leaseWaitMs,
    sessionStatus: superseded ? "superseded" : session === "vs_3412_c" ? "open" : "sealed",
    superseded,
  };
}
const verification: VerificationRow[] = [
  row("vs_3412_a", "4be1c09", "01-lint", "lint", "npm run verify:lint", 118, 116, "passed", null, true),
  row("vs_3412_a", "4be1c09", "02-types", "typecheck", "npm run verify:typecheck", 116, 112, "passed", null, true),
  row("vs_3412_a", "4be1c09", "03-targeted", "targeted-tests", "npm run test:targeted", 112, 104, "failed", null, true),
  row("vs_3412_b", "9d03e7a", "01-lint", "lint", "npm run verify:lint", 100, 98, "passed", null),
  row("vs_3412_b", "9d03e7a", "02-types", "typecheck", "npm run verify:typecheck", 98, 95, "passed", null),
  row("vs_3412_b", "9d03e7a", "03-targeted", "targeted-tests", "npm run test:targeted", 95, 88, "passed", null),
  row("vs_3412_b", "9d03e7a", "04-db", "database-tests", "npm run test:db", 88, 68, "passed", 12 * MIN),
  row("vs_3412_b", "9d03e7a", "05-build", "application-build", "npm run build", 68, 65, "passed", null),
  row("vs_3412_c", "e71f5a2", "01-lint", "lint", "npm run verify:lint", 50, 48, "passed", null),
  row("vs_3412_c", "e71f5a2", "02-types", "typecheck", "npm run verify:typecheck", 48, 45, "passed", null),
  row("vs_3412_c", "e71f5a2", "04-db", "database-tests", "npm run test:db", 44, null, "running", null),
  // Witnessed on an orb, outside the run's worktree: it reaches the run by its commit.
  ...[
    row("vs_orb_9d03", "9d03e7a", "01-lint", "lint", "npm run verify:lint", 86, 85, "passed", null),
    row("vs_orb_9d03", "9d03e7a", "04-db", "database-tests", "npm run test:db", 85, 74, "passed", null),
  ].map((entry): VerificationRow => ({ ...entry, threadId: null, worktree: "orb-3/npi-manager", hostLabel: "orb-3", matchedBy: "head" })),
];

/** A flat synthetic screenshot, drawn as SVG so the demo stays one file. */
function shot(label: string, dark: boolean): string {
  const bg = dark ? "#17181b" : "#ffffff";
  const fg = dark ? "#e8e8ea" : "#18181b";
  const muted = dark ? "#2a2b30" : "#ececf0";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><rect width="640" height="400" fill="${bg}"/><rect x="24" y="24" width="592" height="40" rx="6" fill="${muted}"/><rect x="24" y="88" width="380" height="14" rx="4" fill="${muted}"/><rect x="24" y="114" width="300" height="14" rx="4" fill="${muted}"/><rect x="24" y="150" width="592" height="200" rx="8" fill="none" stroke="${muted}" stroke-width="2"/><rect x="360" y="300" width="256" height="76" rx="8" fill="${dark ? "#3b1f20" : "#fdecec"}" stroke="#dc3c3d"/><text x="376" y="330" font-family="system-ui" font-size="14" fill="${fg}">Row 41: duplicate supplier SKU</text><text x="376" y="354" font-family="system-ui" font-size="12" fill="${fg}" opacity="0.7">Skipped. Fix the SKU and import again.</text><text x="36" y="50" font-family="system-ui" font-size="14" fill="${fg}">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
const screenshotsByRoot = new Map([
  [
    A,
    [
      { id: "att_1", fileName: "import-error-toast-light.png", url: shot("Supplier import · light", false), taskKey: "NM-3412", createdAt: ago(70) },
      { id: "att_2", fileName: "import-error-toast-dark.png", url: shot("Supplier import · dark", true), taskKey: "NM-3412", createdAt: ago(69) },
    ],
  ],
]);

// ---------- the index, exactly as the server builds it ----------

const activities = new Map<string, ThreadActivity>();
const slims = new Map<string, SlimEvent[]>();
for (const facts of threads) {
  const slim = (events.get(facts.id) ?? []).map((raw) => slimEvent(raw, { hasParent: facts.parentId !== null })).filter((entry) => entry !== null);
  slims.set(facts.id, slim);
  activities.set(facts.id, deriveActivity(facts.id, slim, !["active", "pending", "starting"].includes(facts.status)));
}
const index = buildIndex({
  now: NOW,
  threads,
  activities,
  desks,
  projectNames: new Map([
    ["proj_npi", "npi-manager"],
    ["proj_bbf", "bb-plugin-factory"],
  ]),
  hostNames: new Map([
    ["host_mini", "Mac mini"],
    ["host_mbp", "MacBook Pro"],
  ]),
  trail,
  openDecisions,
  blockedKeys: new Set(["NM-3377"]),
  // The builder's comment on NM-3377 when it stopped.
  blockedNotes: new Map([["NM-3377", { at: ago(60 * 20), line: "the Okta sandbox tenant needs an admin to approve the app" }]]),
  prs,
  taskLabels: new Map(),
  // O's newest event, read because its turn has run more than a day with nothing indexed since.
  latestEvents: new Map([[O, ago(60 * 27)]]),
  // P began as Avery's Discord message: the Discord plugin's starts.authors names them.
  requesters: new Map([[P, { name: "Avery Lane", githubLogin: "avery-lane", discordId: "100000000000001111" }]]),
  requestersKnown: true,
  // H's PR merged at 6 h ago by GitHub's clock, from Factory's GitHub read.
  prEndings: new Map([["https://github.com/example/npi-manager/pull/2859", ago(60 * 6)]]),
});
const runs = listRuns(index);

// ---------- the check-ins ----------

/** A local calendar date `days` from today, as BB Tasks stores a due date. */
function dayFromNow(days: number): string {
  const date = new Date(NOW + days * 24 * 60 * MIN);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const attachedTo = (threadId: string, minutesAgo: number) => ({ threadId, title: index.byId.get(threadId)?.title ?? "Archived thread", liveStatus: "idle", updatedAt: ago(minutesAgo) });
const taskFacts: TaskFacts = {
  missingThreads: new Map([
    ["thr_z3331gone0", { live: false, archived: true, deleted: false, movedAt: ago(60 * 50), projectId: "proj_npi" }],
    ["thr_z3344wait0", { live: false, archived: false, deleted: false, movedAt: ago(60 * 40), projectId: "proj_npi" }],
  ]),
  decisions: [
    { key: "NM-3456", title: "Publish Factory views: public fork or private repo?", labels: ["decision"], dueDate: dayFromNow(4), createdAt: ago(96), parentKey: "NM-3430", asker: B },
    { key: "NM-3461", title: "Approve the Okta admin request for the sandbox tenant", labels: ["approval"], dueDate: dayFromNow(-1), createdAt: ago(60 * 19), parentKey: "NM-3377", asker: null },
    { key: "NM-3470", title: "Pick the scorecard's default sort", labels: ["decision", "approval"], dueDate: dayFromNow(0), createdAt: ago(60 * 3), parentKey: null, asker: null },
    { key: "NM-3473", title: "Keep the weekly PR deck after the bots retire?", labels: ["decision"], dueDate: null, createdAt: ago(60 * 30), parentKey: null, asker: null },
  ],
  inProgress: [
    { key: "NM-3412", title: "Unify supplier import errors", updatedAt: ago(64), threads: [attachedTo(A, 64), attachedTo(Aqual, 64)] },
    { key: "NM-3377", title: "Supplier SSO with Okta", updatedAt: ago(60 * 20), threads: [attachedTo(F, 60 * 20), attachedTo(Fbuild, 60 * 20)] },
    { key: "NM-3352", title: "Reconcile supplier invoices", updatedAt: ago(60 * 31), threads: [attachedTo(O, 60 * 31)] },
    { key: "NM-3349", title: "Send supplier onboarding emails", updatedAt: ago(60 * 24 * 3 + 200), threads: [] },
    { key: "NM-3331", title: "Retire the old supplier portal", updatedAt: ago(60 * 24 * 4), threads: [attachedTo("thr_z3331gone0", 60 * 50)] },
    { key: "NM-3344", title: "Rotate the Okta signing key", updatedAt: ago(60 * 24 * 2), threads: [attachedTo("thr_z3344wait0", 60 * 40)] },
  ],
  // A gate that wakes NM-3344's thread; its condition names NM-3349, which still stalls.
  gates: [{ name: "Wake thr_z3344wait0: task-done NM-3349", mode: "script", targetThreadId: null }],
  gatesCheckedAt: ago(12),
  statusMoves: [
    { key: "NM-3412", title: "Unify supplier import errors", to: "In review", by: "Peter Kim", dispatchedTo: null, at: ago(64), changes: 1 },
    { key: "NM-3388", title: "Order history CSV export", to: "In review", by: "Merge desk", dispatchedTo: null, at: ago(121), changes: 2 },
    { key: "NM-3420", title: "Vendor scorecard page", to: "In Progress", by: null, dispatchedTo: "Builder", at: ago(249), changes: 1 },
    { key: "NM-3401", title: "Fix the login copy", to: "Done", by: "Merge desk", dispatchedTo: null, at: ago(60 * 6), changes: 3 },
    { key: "NM-3461", title: "Approve the Okta admin request for the sandbox tenant", to: "Todo", by: "Chief desk", dispatchedTo: null, at: ago(60 * 19), changes: 1 },
  ],
};
const checkIns: CheckIns = buildCheckIns(index, runs, taskFacts);

export function demoRunsList(): { now: number; runs: RunSummary[]; sources: SourceHealth; checkIns: CheckIns } {
  return { now: NOW, runs, sources: { indexedAt: NOW - 40_000, threads: threads.length, pendingThreads: 0, unavailable: [] }, checkIns };
}
export function demoRunDetail(rootId: string, view: PageView & { before: number | null }): RunDetail | null {
  const detail = runDetail(
    index,
    rootId,
    {
      // The server reads only the rows that reached this run; here they are all NM-3412's.
      verification: rootId === A ? verification : [],
      decisions: decisionsByRoot.get(rootId) ?? [],
      screenshots: screenshotsByRoot.get(rootId) ?? [],
      unavailable: [],
      tasksPending: false,
    },
    view,
  );
  if (detail === null) return null;
  // The selected agent's conversation, as the server's handler builds it from the store.
  const selected = view.threadId ?? rootId;
  const members = index.membership.members.get(rootId) ?? index.itemMembers.get(rootId) ?? [];
  const thread = index.byId.get(selected);
  if (thread === undefined || !members.includes(selected)) return { ...detail, conversation: null };
  const earlier = (slims.get(selected) ?? []).filter((event) => view.before === null || event.seq < view.before);
  const { conversation } = conversationPage(selected, earlier.slice(-EVENT_WINDOW), replies.get(selected) ?? new Map(), {
    parentId: thread.parentId,
    titleOf: (id) => index.byId.get(id)?.title ?? null,
    working: isWorking(thread),
    before: view.before,
    moreBefore: earlier.length > EVENT_WINDOW,
  });
  return { ...detail, conversation };
}
export const FEATURED_RUN = A;

// ---------- Contributors ----------
// GitHub's search results and the Discord plugin's reply threads as the
// background reads store them, joined by the plugin's own buildContributors.

/** A made-up 40-character head SHA per pull request number. */
const headOf = (number: number) => (number.toString(16) + "c0ffee9a1b2d3e4f").repeat(5).slice(0, 40);
const pr = (repo: string, number: number, title: string, author: string, state: GithubFacts["prs"][number]["state"], updated: number, extra: Partial<GithubFacts["prs"][number]> = {}) => ({
  repo,
  number,
  title,
  url: `https://github.com/${repo}/pull/${number}`,
  state,
  review: "review_required" as const,
  checks: "passing" as const,
  headSha: headOf(number),
  author,
  createdAt: ago(updated + 60 * 20),
  updatedAt: ago(updated),
  endedAt: state === "merged" || state === "closed" ? ago(updated) : null,
  inWindow: true,
  ...extra,
});
const issue = (repo: string, number: number, title: string, author: string, state: "open" | "closed", updated: number) => ({
  repo,
  number,
  title,
  url: `https://github.com/${repo}/issues/${number}`,
  state,
  author,
  createdAt: ago(updated + 60 * 30),
  updatedAt: ago(updated),
  inWindow: true,
});
const NPI = "example/npi-manager";
const FACTORY = "example/bb-plugin-factory";
const github: GithubFacts = {
  state: "ok",
  readAt: ago(4),
  reason: null,
  repos: [NPI, FACTORY],
  windowDays: 30,
  truncated: [],
  viewer: "peter-demo",
  prs: [
    pr(NPI, 2874, "Show supplier lead times on the order form", "avery-lane", "open", 35),
    pr(NPI, 2868, "Round invoice totals to the cent", "avery-lane", "draft", 60 * 3, { checks: "pending" }),
    pr(NPI, 2852, "Fix the vendor search debounce", "avery-lane", "merged", 60 * 26),
    pr(NPI, 2861, "Order history CSV export", "jordan-reyes", "open", 121, { review: "approved" }),
    pr(NPI, 2870, "Retry failed webhook deliveries", "jordan-reyes", "open", 60 * 5, { checks: "failing" }),
    pr(FACTORY, 31, "Add a dark mode toggle to the dashboard", "jordan-reyes", "open", 60 * 8),
    pr(NPI, 2848, "Bump the PDF library", "jordan-reyes", "closed", 60 * 24 * 3, { checks: "none" }),
    // Open since before the window: it still counts toward Jordan's open pull requests.
    pr(NPI, 2611, "Spike: supplier EDI import", "jordan-reyes", "draft", 60 * 24 * 41, { checks: "none", inWindow: false }),
    ...[2840, 2841, 2842, 2843, 2844, 2845].map((number, offset) => pr(NPI, number, `Supplier portal slice ${offset + 1}`, "sam-okafor", "open", 60 * (30 + offset * 7), { checks: offset === 2 ? "failing" : "passing", review: offset === 0 ? "changes_requested" : "review_required" })),
    pr(NPI, 2880, "Tidy the onboarding copy", "peter-demo", "open", 20),
  ],
  issues: [
    issue(NPI, 2877, "Lead times show in days, suppliers quote weeks", "avery-lane", "open", 60 * 2),
    issue(NPI, 2860, "Webhook retries can double-post", "jordan-reyes", "closed", 60 * 24 * 2),
    issue(FACTORY, 29, "Dashboard is hard to read at night", "morgan-diaz", "open", 60 * 30),
  ],
};
const discordThread = (threadId: string, authorId: string, authorName: string | null, githubLogin: string | null, request: string, state: DiscordThreadIn["state"], at: number, extra: Partial<DiscordThreadIn> = {}): DiscordThreadIn => ({
  threadId,
  guildId: "900000000000000001",
  channelId: "900000000000000002",
  authorId,
  authorName,
  githubLogin,
  request,
  state,
  openQuestion: null,
  runThreadId: null,
  taskKey: null,
  createdAt: ago(at),
  ...extra,
});
const discordThreads: DiscordThreadIn[] = [
  discordThread("910000000000000001", "100000000000001111", "Avery Lane", "avery-lane", "Can invoice totals round to the cent? Finance keeps finding 0.001 drift", "started", 60 * 7 + 5, { runThreadId: P, taskKey: "NM-3366" }),
  discordThread("910000000000000002", "100000000000001111", "Avery Lane", "avery-lane", "Supplier lead times on the order form", "asked", 60 * 2, { openQuestion: "Pick one: a new feature, a fix to the order form, a question" }),
  discordThread("910000000000000003", "100000000000002222", "Jordan Reyes", "jordan-reyes", "Why do webhook retries double-post?", "replied", 60 * 30),
  discordThread("910000000000000004", "100000000000004321", null, null, "is there a way to export the vendor list as excel", "replied", 60 * 9),
  discordThread("910000000000000005", "100000000000005555", "Riley Chen", null, "the login page says 'Sign on' but the button says 'Log in'", "refused", 60 * 50),
];
// One open pull request's detail, as GitHub's GraphQL reply would carry it,
// through the plugin's own parseGithubDetail. #2868 is Avery's GitHub-only
// draft with their receipt for the current head, an older one, failing and
// running checks, and two screenshots. #2874 has only an older receipt of
// theirs, and your qualification at its current head.
const receiptComment = (status: string, head: string, digest: string) =>
  [RECEIPT_MARKER, "## Verification receipt", "", `- Status: **${status}**`, `- Verified HEAD: \`${head}\``, `- Receipt: \`${digest.repeat(64).slice(0, 64)}\``, `- Public receipt: \`${digest.split("").reverse().join("").repeat(64).slice(0, 64)}\``].join("\n");
const OLD_2868 = "5e1d0c9b8a7f6e5d4c3b2a19087f6e5d4c3b2a10";
const OLD_2874 = "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b";
function detailReply(repo: string, number: number, extra: { body?: string; checks?: unknown[]; comments?: unknown[] }) {
  const url = `https://github.com/${repo}/pull/${number}`;
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          number,
          url,
          headRefOid: headOf(number),
          body: extra.body ?? "",
          commits: { nodes: [{ commit: { oid: headOf(number), statusCheckRollup: { state: "PENDING", contexts: { totalCount: extra.checks?.length ?? 0, nodes: extra.checks ?? [] } } } }] },
          comments: { totalCount: extra.comments?.length ?? 0, nodes: extra.comments ?? [] },
        },
      },
    },
  });
}
const job = (repo: string, name: string, status: string, conclusion: string | null, minutes: number) => ({ __typename: "CheckRun", name, status, conclusion, detailsUrl: `https://github.com/${repo}/actions/runs/7${minutes}0/job/${name.length}${minutes}`, completedAt: conclusion === null ? null : new Date(ago(minutes)).toISOString() });
const note = (repo: string, number: number, login: string, body: string, minutes: number) => ({ url: `https://github.com/${repo}/pull/${number}#issuecomment-20${number}${minutes}`, createdAt: new Date(ago(minutes)).toISOString(), updatedAt: new Date(ago(minutes)).toISOString(), author: { __typename: "User", login }, body });
const detailReplies: [string, number, Parameters<typeof detailReply>[2]][] = [
  [
    NPI,
    2868,
    {
      body: "Rounds invoice totals to the cent at the line and the total.\n\n![Invoice totals before and after rounding](https://github.com/user-attachments/assets/4b7e2c10-demo-0000-0000-000000002868)",
      checks: [
        job(NPI, "typecheck", "COMPLETED", "SUCCESS", 170),
        job(NPI, "unit", "COMPLETED", "SUCCESS", 168),
        job(NPI, "db-tests", "COMPLETED", "FAILURE", 165),
        job(NPI, "e2e", "IN_PROGRESS", null, 160),
        job(NPI, "lint", "COMPLETED", "SUCCESS", 171),
        job(NPI, "storybook", "COMPLETED", "SKIPPED", 171),
        { __typename: "StatusContext", context: "preview/vercel", state: "SUCCESS", targetUrl: "https://vercel.example.com/example/npi-manager/deploy/2868", createdAt: new Date(ago(166)).toISOString() },
      ],
      comments: [
        note(NPI, 2868, "avery-lane", receiptComment("incomplete", OLD_2868, "7e3a"), 60 * 20),
        note(NPI, 2868, "jordan-reyes", "Does this also round the CSV export?", 60 * 6),
        note(NPI, 2868, "avery-lane", `${receiptComment("satisfied", headOf(2868), "a91f")}\n\nThe invoice page after the change:\n\n<img width="720" alt="Invoice page with rounded totals" src="https://github.com/user-attachments/assets/4b7e2c10-demo-0000-0000-000000002869" />`, 60 * 3 + 5),
      ],
    },
  ],
  [
    NPI,
    2874,
    {
      checks: [job(NPI, "typecheck", "COMPLETED", "SUCCESS", 40), job(NPI, "unit", "COMPLETED", "SUCCESS", 39), job(NPI, "e2e", "COMPLETED", "SUCCESS", 37)],
      comments: [note(NPI, 2874, "avery-lane", receiptComment("satisfied", OLD_2874, "b04c"), 60 * 5), note(NPI, 2874, "peter-demo", receiptComment("satisfied", headOf(2874), "c55d"), 30)],
    },
  ],
  [NPI, 2870, { checks: [job(NPI, "typecheck", "COMPLETED", "SUCCESS", 300), job(NPI, "unit", "COMPLETED", "FAILURE", 298)] }],
  [FACTORY, 31, { checks: [job(FACTORY, "test", "COMPLETED", "SUCCESS", 470)] }],
];
const prDetails = new Map<string, PrDetailEntry>(
  detailReplies.map(([repo, number, extra]) => {
    const parsed = parseGithubDetail(detailReply(repo, number, extra));
    if (!parsed.ok) throw new Error(`demo detail for ${repo}#${number} did not parse`);
    return [`https://github.com/${repo}/pull/${number}`, { readAt: ago(4), detail: parsed.read, failure: null }];
  }),
);

/** One contributor's pull request page, from the demo's Contributors and the detail above. */
export function demoContributorPr(input: { personId: string; repo: string; number: number }, state: "ok" | "github-down" | "discord-down" = "ok"): ContributorPrView {
  return buildContributorPr({ now: NOW, contributors: demoContributors(state), details: prDetails, ...input });
}

export function demoContributors(state: "ok" | "github-down" | "discord-down" = "ok"): ContributorsView {
  return buildContributors({
    now: NOW,
    github: state === "github-down" ? { ...github, state: "unavailable", reason: GITHUB_FAILURES.not_signed_in, prs: [], issues: [], viewer: null } : github,
    discord: state === "discord-down" ? { state: "unavailable", readAt: null, reason: "The Discord plugin is not running" } : { state: "ok", readAt: ago(2), reason: null, threads: discordThreads },
    runs,
    runOfPr: prRuns(index),
    rootOf: index.membership.rootOf,
    openPrLimit: 5,
    owner: { logins: ["peter-demo"], from: "setting" },
    readAt: ago(2),
  });
}

// ---------- per-person workload (FV-67) ----------

/** The people the Discord plugin's People records name in the demo, and its owner. */
export const DEMO_PEOPLE: WorkloadPersonIn[] = [
  { id: "100000000000000001", name: "Peter", githubLogin: "peter-demo", owner: true },
  { id: "100000000000001111", name: "Avery Lane", githubLogin: "avery-lane", owner: false },
  { id: "100000000000002222", name: "Jordan Reyes", githubLogin: "jordan-reyes", owner: false },
  { id: "100000000000005555", name: "Riley Chen", githubLogin: null, owner: false },
];

/** The workload read for the demo's people, from the same runs and GitHub read as Runs and Contributors. */
export function demoWorkload(people: readonly WorkloadPersonIn[] = DEMO_PEOPLE, state: "ok" | "github-down" | "discord-down" = "ok"): WorkloadView {
  return buildWorkload({
    now: NOW,
    people,
    runs,
    requestersKnown: state !== "discord-down",
    github: state === "github-down" ? { ...github, state: "unavailable", reason: GITHUB_FAILURES.not_signed_in, prs: [] } : github,
    ownerLogins: ["peter-demo"],
    unavailable: [],
  });
}

// ---------- the dashboard ----------

const METRICS_COMMAND = METRICS_COMMAND_EXAMPLE;
const metricsOutput = JSON.stringify(metricsFixture);
// The MacBook Pro is not the BB server host: its report marks BB activity
// unavailable and holds zeros there, so the Dashboard shows the Mac mini's.
// The same goes for spending, on the Spending tab.
// Verification is host-local, so its own (smaller) numbers add to the total.
const NO_CYCLE = { medianMs: null, p75Ms: null, n: null };
const partialOutput = JSON.stringify({
  ...metricsFixture,
  series: {
    ...metricsFixture.series,
    runsStarted: metricsFixture.series.days.map(() => 0),
    humanTurns: metricsFixture.series.days.map(() => ({ start: 0, steer: 0, recover: 0, review: 0 })),
    verification: metricsFixture.series.verification.map((day) => ({ passed: Math.round(day.passed * 0.3), failed: Math.round(day.failed * 0.5) })),
  },
  verificationByRequirement: metricsFixture.verificationByRequirement
    .filter((row) => row.requirement !== "database")
    .map((row) => ({ ...row, runs: Math.round(row.runs * 0.3), failed: Math.round(row.failed * 0.5), leaseWaitMedianMs: null })),
  totals: { ...metricsFixture.totals, humanTurnsPerMergedPr: null },
  cycleTime: { ...metricsFixture.cycleTime, kickoffToPr: NO_CYCLE, kickoffToMerge: NO_CYCLE },
  runsBySeat: [],
  // Spending reads the token ledger, which only the BB server host has.
  spending: { ...metricsFixture.spending, totals: { ...metricsFixture.spending.totals, costUsd: 0 }, costPerMergedPr: null, bySeat: [], byStage: [], byModel: [], byEpic: [] },
  coverage: { pullRequests: "complete", bbActivity: "unavailable", verification: "complete", bbActivityAndPullRequests: "unavailable", spending: "unavailable" },
  coverageNotes: ["BB activity is reported by the BB server host.", "bbActivityAndPullRequests: needs bbActivity.", "spending: the token ledger is on the BB server host."],
});
// `?metrics=github-down`: the Mac mini (the BB server host) could not read
// GitHub, so neither host has turns per merged PR or the kickoff times, while
// pull requests still come from the MacBook Pro and BB activity from the mini.
const githubDownOutput = JSON.stringify({
  ...metricsFixture,
  series: { ...metricsFixture.series, prsOpened: metricsFixture.series.days.map(() => 0), prsMerged: metricsFixture.series.days.map(() => 0) },
  totals: { ...metricsFixture.totals, prsOpened: 0, prsMerged: 0, humanTurnsPerMergedPr: null },
  cycleTime: { kickoffToPr: NO_CYCLE, prToReady: NO_CYCLE, readyToMerge: NO_CYCLE, kickoffToMerge: NO_CYCLE },
  coverage: { pullRequests: "unavailable", bbActivity: "complete", verification: "complete", bbActivityAndPullRequests: "unavailable" },
  coverageNotes: ["GitHub could not be read: HTTP 502.", "bbActivityAndPullRequests: needs pullRequests."],
});
const GITHUB_DOWN = typeof location !== "undefined" && new URLSearchParams(location.search).get("metrics") === "github-down";
let lastRun = NOW - 14 * MIN;
export function demoDashboard(projectId: string | null, refreshing = false, range = "7d"): DashboardView {
  const projects = [
    { id: "proj_npi", name: "npi-manager", configured: true },
    { id: "proj_bbf", name: "bb-plugin-factory", configured: false },
  ];
  const chosen = projectId ?? "proj_npi";
  if (chosen !== "proj_npi") return { projects, projectId: chosen, command: null, hosts: [], refreshing: false, range: null, rangeApplies: false };
  return {
    projects,
    projectId: chosen,
    command: METRICS_COMMAND,
    hosts: [
      { hostId: "host_mini", hostLabel: "Mac mini", ranAt: lastRun, ok: true, durationMs: 8_400, error: null, output: GITHUB_DOWN ? githubDownOutput : metricsOutput },
      { hostId: "host_mbp", hostLabel: "MacBook Pro", ranAt: lastRun, ok: false, durationMs: 2_100, error: "The command exited with 1: npm error Missing script: \"metrics:factory\"", output: partialOutput },
    ],
    refreshing,
    range,
    rangeApplies: true,
  };
}
export function markRefreshed() {
  lastRun = Date.now();
}

// ---------- Engineering ----------

// The Mac mini holds the verification store, so it scores every rule. The
// MacBook Pro has none: its review churn rule is unavailable, and the
// proposals aimed at it wait for a score, as factory:score re-scores them.
const engineeringOutput = JSON.stringify(engineeringFixture);
const noStoreOutput = JSON.stringify({
  ...engineeringFixture,
  firedCount: 1,
  scorers: engineeringFixture.scorers.map((scorer) =>
    scorer.id === "review-churn"
      ? { ...scorer, status: "unavailable", currentValue: null, metrics: null, trend: { bucket: "day", measure: null, points: [] }, evidence: [], notes: ["Needs findingLedgers and reviewReads, which are unavailable."] }
      : scorer,
  ),
  proposals: engineeringFixture.proposals.map((proposal) =>
    proposal.ruleId === "review-churn"
      ? { ...proposal, after: null, status: "pending_recheck", evidence: { ruleStatus: "unavailable", delta: null, reason: "rule review-churn is unavailable, so the score is unknown" } }
      : proposal,
  ),
  coverage: {
    ...engineeringFixture.coverage,
    inputs: { ...engineeringFixture.coverage.inputs, findingLedgers: "unavailable", reviewReads: "unavailable" },
    notes: ["findingLedgers: verification store: this checkout has no verification store"],
  },
});
let lastScore = NOW - 41 * MIN;
export function demoEngineering(projectId: string | null, refreshing = false): EngineeringView {
  const projects = [
    { id: "proj_npi", name: "npi-manager", configured: true },
    { id: "proj_bbf", name: "bb-plugin-factory", configured: false },
  ];
  const chosen = projectId ?? "proj_npi";
  if (chosen !== "proj_npi") return { projects, projectId: chosen, command: null, hosts: [], refreshing: false, range: null, rangeApplies: false };
  return {
    projects,
    projectId: chosen,
    command: ENGINEERING_COMMAND_EXAMPLE,
    hosts: [
      { hostId: "host_mini", hostLabel: "Mac mini", ranAt: lastScore, ok: true, durationMs: 214_000, error: null, output: engineeringOutput },
      { hostId: "host_mbp", hostLabel: "MacBook Pro", ranAt: lastScore, ok: true, durationMs: 96_000, error: null, output: noStoreOutput },
    ],
    refreshing,
    range: null,
    rangeApplies: false,
  };
}
export function markScored() {
  lastScore = Date.now();
}
