// The Engineering tab (FV-11, NM-3448), rendered through the panel's own
// frame on the server's answer: every scorer with its state and trend, the
// open proposals with their evidence, and shipped proposals before and after,
// a failed re-check called out. The page renders factory:score's report and
// computes nothing; Refresh is the only thing it asks the server for.
import "./tsx.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { forgetReads, keepRead, readText } = await import("../src/ui/reads.ts");
const { HostProvider } = await import("../src/ui/host.tsx");
const { FactoryPage } = await import("../src/ui/factory-page.tsx");
const { EngineeringReport } = await import("../src/ui/engineering-page.tsx");
const { parseEngineering } = await import("../src/engineering.ts");

const FIXTURE = readFileSync(new URL("../src/fixtures/engineering-v1.json", import.meta.url), "utf8");
const SCORE = "npm run --silent factory:score -- --json";
const NOW = Date.now();
const MIN = 60_000;

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'", "&nbsp;": " " };
/** The words a reader sees, in order. */
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&[#a-z0-9]+;/gi, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, " ")
    .trim();
/** The text between two headings, so a section's own rows can be checked. */
function section(text, from, to) {
  const start = text.indexOf(from);
  assert.notEqual(start, -1, `no "${from}" in the page`);
  const end = to === undefined ? text.length : text.indexOf(to, start + from.length);
  assert.notEqual(end, -1, `no "${to}" after "${from}"`);
  return text.slice(start, end);
}

const state = (overrides = {}) => ({ hostId: "host_mini", hostLabel: "Mac mini", ranAt: NOW - 12 * MIN, ok: true, durationMs: 4200, error: null, output: FIXTURE, ...overrides });
const view = (overrides = {}) => ({
  projects: [
    { id: "proj_npi", name: "npi-manager", configured: true },
    { id: "proj_bbf", name: "bb-plugin-factory", configured: false },
  ],
  projectId: "proj_npi",
  command: SCORE,
  hosts: [state()],
  refreshing: false,
  ...overrides,
});

/** Renders the panel at `subPath`, with the server's answers already kept, as a page seen before paints. */
function render(subPath, reads) {
  forgetReads();
  for (const [key, value] of Object.entries(reads)) keepRead(key, { value, text: readText(value) });
  const asked = [];
  const pending = () => new Promise(() => {});
  const host = {
    useChanged() {},
    go: (route) => asked.push(["go", route]),
    engineeringGet: pending,
    engineeringRefresh: (projectId) => (asked.push(["engineeringRefresh", projectId]), pending()),
    dashboardGet: pending,
    dashboardRefresh: pending,
  };
  const html = renderToStaticMarkup(createElement(HostProvider, { value: host }, createElement(FactoryPage, { subPath })));
  return { html, text: textOf(html), asked };
}

test("the Factory panel has an Engineering tab beside Dashboard, current on its own route", () => {
  const { html } = render("engineering/proj_npi", { "engineering_get:proj_npi": view() });
  const tabs = [...html.matchAll(/<nav[^>]*aria-label="Factory"[^>]*>([\s\S]*?)<\/nav>/g)][0][1];
  assert.deepEqual([...tabs.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((match) => match[1]), ["Runs", "Dashboard", "Engineering"]);
  assert.match(tabs, /aria-current="page"[^>]*>Engineering</);
  assert.doesNotMatch(tabs, /aria-current="page"[^>]*>Dashboard</);
});

test("Engineering renders each scorer's state, the open proposal with its evidence, and shipped proposals before and after", () => {
  const { html, text } = render("engineering/proj_npi", { "engineering_get:proj_npi": view() });
  assert.match(text, /Ran 12 min ago on Mac mini · runs hourly/);
  assert.match(html, /<button[^>]*>(?:<svg[\s\S]*?<\/svg>)?Refresh<\/button>/);
  assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*>(?:<svg[\s\S]*?<\/svg>)?Refresh/);
  assert.match(text, /Charts Tables/);
  assert.doesNotMatch(text, /Sample data/);
  assert.match(text, /Rules fired 2 of 3/);

  const scorers = section(text, "Scorers", "Open proposals");
  const fired = section(scorers, "Verification time lost to repeat failures", "Review churn");
  assert.match(fired, /Fired/);
  assert.match(fired, /Fix \(PR\)/);
  assert.match(fired, /Current 2 · threshold ≥ 1 repeatTests/);
  assert.match(fired, /failed commands with a repeat test/, "the trend names its measure");
  assert.match(fired, /Evidence · 2 rows/);
  assert.match(fired, /__tests__\/inventory\/count-refresh\.test\.ts/);
  assert.match(fired, /count refresh > settles after a late snapshot/);
  const quiet = section(scorers, "Debt ratchets", "Verification time lost to repeat failures");
  assert.match(quiet, /Quiet/);
  assert.match(quiet, /No evidence rows/);
  const churn = section(scorers, "Review churn");
  assert.match(churn, /Rule change \(owner approval\)/);
  assert.match(churn, /1 detached ledger\(s\) name no pull request and were skipped\./);

  const open = section(text, "Open proposals", "Shipped proposals");
  assert.match(open, /Fix the count refresh test's late snapshot race/);
  assert.match(open, /NM-3460/);
  assert.match(open, /Verification time lost to repeat failures/, "names its target scorer");
  assert.match(open, /Success measure repeatTests falls by 1/);
  assert.match(open, /Re-check Set when it ships · the rule's window is 14 days/);
  assert.match(open, /__tests__\/inventory\/count-refresh\.test\.ts/, "its target scorer's evidence rows come with it");

  const shipped = section(text, "Shipped proposals");
  assert.match(shipped, /Remove baseline rows for deleted files .*Moved score/);
  assert.match(shipped, /3 → 0/);
  assert.match(shipped, /Add a lock race checklist to the implementer brief .*Failed re-check/);
  assert.match(shipped, /Did not move its score by the re-check date\. Revert it or close it out\./);
  assert.match(shipped, /2 → 2/);
  assert.match(shipped, /Route lock changes to the concurrency reviewer .*Waiting for re-check/);
  assert.ok(shipped.indexOf("Add a lock race checklist") < shipped.indexOf("Remove baseline rows"), "a failed re-check is listed first");

  assert.equal(text.includes("—"), false, "no em dashes");
});

test("with no engineering command, the page shows the sample report under an honest banner and Refresh is off", () => {
  const { html, text } = render("engineering/proj_bbf", { "engineering_get:proj_bbf": view({ projectId: "proj_bbf", command: null, hosts: [] }) });
  assert.match(text, /Sample data, not bb-plugin-factory/);
  assert.match(text, /"project": "proj_bbf", "engineering": "npm run --silent factory:score -- --json"/);
  assert.match(text, /No engineering command set/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>(?:<svg[\s\S]*?<\/svg>)?Refresh/);
  assert.match(text, /Verification time lost to repeat failures .*Fired/);
  assert.match(text, /Failed re-check/);
});

test("configured but not run yet, or failed with no report: an honest empty state, never the sample", () => {
  const notRun = render("engineering/proj_npi", { "engineering_get:proj_npi": view({ hosts: [state({ ranAt: null, ok: false, durationMs: null, output: null })] }) }).text;
  assert.match(notRun, /The engineering command has not run yet/);
  assert.match(notRun, /Press Refresh to run it now\./);
  assert.doesNotMatch(notRun, /Sample data|Verification time lost/);
  const running = render("engineering/proj_npi", { "engineering_get:proj_npi": view({ refreshing: true, hosts: [state({ ranAt: null, ok: false, durationMs: null, output: null })] }) }).text;
  assert.match(running, /Running the engineering command/, "a run going says so instead of the empty state");

  const failed = render("engineering/proj_npi", {
    "engineering_get:proj_npi": view({ hosts: [state({ ok: false, output: null, error: 'The command exited with 1: npm error Missing script: "factory:score"' })] }),
  }).text;
  assert.match(failed, /No factory score to show/);
  assert.match(failed, /npm error Missing script: "factory:score"/);
  assert.match(failed, new RegExp(SCORE.replace(/[-]/g, "\\-")));
  assert.doesNotMatch(failed, /Sample data|Verification time lost/);
});

test("a failed last run over a good report says so and keeps the last good report on screen", () => {
  const { text } = render("engineering/proj_npi", { "engineering_get:proj_npi": view({ hosts: [state({ ok: false, error: "The command timed out." })] }) });
  assert.match(text, /The last run failed \(The command timed out\.\)\. Showing the last good result\./);
  assert.match(text, /Verification time lost to repeat failures/);
});

test("with two machines, a Machine picker shows, and the machine that has a report is shown first", () => {
  const { html, text } = render("engineering/proj_npi", {
    "engineering_get:proj_npi": view({ hosts: [state({ hostId: "host_mbp", hostLabel: "MacBook Pro", ok: false, output: null, error: "The command exited with 1: no checkout" }), state()] }),
  });
  assert.match(html, /aria-label="Machine"/);
  assert.match(text, /on Mac mini/);
  assert.match(text, /Verification time lost to repeat failures/);
});

test("an unavailable scorer says why, and an input the report could not read is named", () => {
  const draft = JSON.parse(FIXTURE);
  Object.assign(draft.scorers[1], { status: "unavailable", currentValue: null, metrics: null, trend: { bucket: "day", measure: null, points: [] }, evidence: [], notes: ["Needs verifyFailures, which is unavailable."] });
  draft.firedCount = 1;
  draft.coverage.inputs.verifyFailures = "unavailable";
  draft.coverage.notes = ["verifyFailures: verify:failures exited with 1"];
  const { text } = render("engineering/proj_npi", { "engineering_get:proj_npi": view({ hosts: [state({ output: JSON.stringify(draft) })] }) });
  const entry = section(text, "Verification time lost to repeat failures", "Review churn");
  assert.match(entry, /Unavailable/);
  assert.match(entry, /Needs verifyFailures, which is unavailable\./);
  assert.match(entry, /Current – · threshold ≥ 1 repeatTests/);
  assert.match(text, /Not read: verify:failures\. verifyFailures: verify:failures exited with 1/);
});

test("a report run without a proposal ledger says so instead of showing no proposals as none", () => {
  const draft = JSON.parse(FIXTURE);
  draft.proposals = [];
  draft.coverage.inputs.proposals = "not-requested";
  const { text } = render("engineering/proj_npi", { "engineering_get:proj_npi": view({ hosts: [state({ output: JSON.stringify(draft) })] }) });
  assert.match(text, /factory:score ran without a proposal ledger, so no proposals were re-scored\. Pass --proposals <file> to add them\./);
});

test("the tables view lists each trend by day and the shipped proposals' before and after", () => {
  const parsed = parseEngineering(FIXTURE);
  const html = renderToStaticMarkup(createElement(EngineeringReport, { report: parsed.report, view: "tables", error: null, command: SCORE }));
  const text = textOf(html);
  assert.match(text, /Day failed commands with a repeat test/);
  assert.match(text, /Proposal Rule Before After Fell by Target Re-check by Result/);
  assert.match(text, /P-5 .*Review churn 2 2 0 1 .*Failed re-check/);
});

test("the dashboard still renders its sample and its own report", () => {
  const sample = render("dashboard", { "dashboard_get:null:7d": { projects: [{ id: "proj_npi", name: "npi-manager", configured: false }], projectId: "proj_npi", command: null, hosts: [], refreshing: false, range: "7d", rangeApplies: false } }).text;
  assert.match(sample, /Sample data, not npi-manager/);
  assert.match(sample, /npi-manager Dashboard Productivity Spending Scorers/);
  const metrics = readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8");
  const live = render("dashboard/proj_npi", {
    "dashboard_get:proj_npi:7d": { projects: [{ id: "proj_npi", name: "npi-manager", configured: true }], projectId: "proj_npi", command: "npm run --silent metrics:factory -- --since 7d --json", hosts: [state({ output: metrics })], refreshing: false, range: "7d", rangeApplies: false },
  }).text;
  assert.match(live, /PRs merged 53/);
});
