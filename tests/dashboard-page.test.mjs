// The Dashboard's date range (NM-3873): the picker sits in the bar over the
// report, the page asks the server for the range it shows, and a project
// without a metrics command shows the sample with no picker.
import "./tsx.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { forgetReads, keepRead, readText } = await import("../src/ui/reads.ts");
const { HostProvider } = await import("../src/ui/host.tsx");
const { FactoryPage } = await import("../src/ui/factory-page.tsx");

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

test("the Dashboard reads the range it shows, and the bar has a date range picker", () => {
  const { html, text } = render({ "dashboard_get:proj_npi:7d": view() });
  assert.match(html, /aria-label="Date range"/);
  assert.match(text, /Last 7 days/);
  assert.match(text, /Ran 5 min ago on Mac mini · runs hourly/);
  assert.match(text, /PRs opened 72/, "the report for the range is on screen");
});

test("a project without a metrics command shows the sample, with no range to pick", () => {
  const { html, text } = render({ "dashboard_get:proj_npi:7d": view({ command: null, hosts: [], rangeApplies: false }) });
  assert.doesNotMatch(html, /aria-label="Date range"/);
  assert.match(text, /Sample data/);
});
