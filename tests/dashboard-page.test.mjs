// The Dashboard (NM-3873): a two-line header, "<project> › Dashboard" with the
// date range and an info button, then the Productivity, Spending and Scorers
// tabs. The page asks the server for the range it shows; when it last ran,
// Refresh, the machine and project pickers and every note about the numbers
// sit behind the info button. A project without a metrics command shows the
// sample with no picker.
import "./tsx.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { forgetReads, keepRead, readText } = await import("../src/ui/reads.ts");
const { HostProvider } = await import("../src/ui/host.tsx");
const { FactoryPage } = await import("../src/ui/factory-page.tsx");
const { DashboardInfo } = await import("../src/ui/dashboard-header.tsx");
const { reportNotes, notesWarn } = await import("../src/ui/dashboard-notes.ts");
const { dashboardSources, parseMetrics } = await import("../src/metrics.ts");

const METRICS = readFileSync(new URL("../src/fixtures/metrics-v1.json", import.meta.url), "utf8");
const RANGED = "npm run --silent metrics:factory -- --since {since} --until {until} --json";
const NOW = Date.now();
const textOf = (html) => html.replace(/<[^>]+>/g, " ").replace(/&[#a-z0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
const view = (overrides = {}) => ({
  projects: [{ id: "proj_npi", name: "npi-manager", configured: true }],
  projectId: "proj_npi",
  command: RANGED,
  hosts: [{ hostId: "host_mini", hostLabel: "Mac mini", ranAt: NOW - 5 * 60_000, ok: true, durationMs: 20_000, error: null, output: METRICS }],
  refreshing: false,
  range: "7d",
  rangeApplies: true,
  ...overrides,
});

function render(reads) {
  forgetReads();
  for (const [key, value] of Object.entries(reads)) keepRead(key, { value, text: readText(value) });
  const asked = [];
  const host = {
    useChanged() {},
    go: () => {},
    dashboardGet: (projectId, range) => (asked.push(["dashboardGet", projectId, range]), new Promise(() => {})),
    dashboardRefresh: () => new Promise(() => {}),
    engineeringGet: () => new Promise(() => {}),
    engineeringRefresh: () => new Promise(() => {}),
  };
  const html = renderToStaticMarkup(createElement(HostProvider, { value: host }, createElement(FactoryPage, { subPath: "dashboard/proj_npi" })));
  return { html, text: textOf(html), asked };
}

test("the header is two lines: where you are with the range and an info button, then the tabs", () => {
  const two = view({ hosts: [view().hosts[0], { ...view().hosts[0], hostId: "host_mbp", hostLabel: "MacBook Pro" }], projects: [...view().projects, { id: "proj_other", name: "other", configured: true }] });
  const { html, text } = render({ "dashboard_get:proj_npi:7d": two });
  assert.match(text, /npi-manager Dashboard Last 7 days Productivity Spending Scorers PRs opened 72/, "the report for the range follows the two lines");
  assert.match(html, /aria-label="Date range"/);
  assert.match(html, /aria-label="About these numbers/);
  assert.match(html, /role="tab" aria-selected="true"[^>]*>Productivity</);
  assert.doesNotMatch(html, /aria-label="Machine|aria-label="Project/, "no machine or project picker in the header, even with two of each");
  assert.doesNotMatch(text, /Refresh|Ran 5 min ago|Charts|Tables/, "run details and the view toggle are behind the info button");
});

test("the info button holds when it ran, Refresh, the pickers and every note, and shows a dot while one warns", () => {
  const data = view({ hosts: [{ ...view().hosts[0], error: "Host is not connected" }] });
  const parsed = parseMetrics(METRICS);
  const own = { hostId: "host_mini", hostLabel: "Mac mini", metrics: parsed.metrics };
  const notes = reportNotes({ refreshError: null, runError: "Host is not connected", rangeNotTaken: null, command: RANGED, metrics: parsed.metrics, sources: dashboardSources(own, [own]), reports: [own] });
  assert.equal(notesWarn(notes), true);
  assert.match(notes[0].text, /The last run failed \(Host is not connected\)\. Showing the last good result\./);
  const html = renderToStaticMarkup(
    createElement(DashboardInfo, { data, state: data.hosts[0], now: NOW, notes, busy: false, schedule: " · runs hourly", view: "charts", onView() {}, onHost() {}, onProject() {}, onRefresh() {} }),
  );
  const text = textOf(html);
  assert.match(text, /Ran 5 min ago on Mac mini · runs hourly Refresh/);
  assert.match(text, /Charts Tables/);
  assert.match(text, /The last run failed/);
  assert.match(text, /From npm run --silent metrics:factory/);
  const calm = reportNotes({ refreshError: null, runError: null, rangeNotTaken: null, command: RANGED, metrics: parsed.metrics, sources: dashboardSources(own, [own]), reports: [own] });
  assert.deepEqual(
    calm.filter((note) => note.tone !== "info").map((note) => note.text),
    ["GPT-6.2 Sol has no list price, so 92.5M tokens are counted but left out of spend."],
    "with the run fine, the one warning left is the sample's unpriced model",
  );
});

test("a project without a metrics command shows the sample, with no range to pick", () => {
  const { html, text } = render({ "dashboard_get:proj_npi:7d": view({ command: null, hosts: [], rangeApplies: false }) });
  assert.doesNotMatch(html, /aria-label="Date range"/);
  assert.match(text, /Sample data/);
});

test("a range with no result yet says it is pulling, not that the command has not run", () => {
  const empty = { hostId: "host_mini", hostLabel: "Mac mini", ranAt: null, ok: false, durationMs: null, error: null, output: null };
  const pulling = render({ "dashboard_get:proj_npi:7d": view({ hosts: [empty], refreshing: true }) }).text;
  assert.match(pulling, /Pulling metrics · Last 7 days/);
  assert.doesNotMatch(pulling, /has not run yet|press Refresh/i);
  const idle = render({ "dashboard_get:proj_npi:7d": view({ hosts: [empty], refreshing: false }) }).text;
  assert.match(idle, /The metrics command has not run yet/, "with nothing running, the empty state stays honest");
});
