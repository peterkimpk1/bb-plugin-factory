// Runs and Contributors as one list (NM-3873): newest activity first, a
// standing coordinator only while it is live, contributors' GitHub and Discord
// items beside the runs, and one row of filters (Mine or All, the statuses, a
// date range and the search).
import "./tsx.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { T0, MIN, resetSeq, thread } from "./fixtures.mjs";

const { buildIndex, listRuns } = await import("../src/view.ts");
const { buildFeed, feedCounts, filterFeed, listBounds, prStatus } = await import("../src/ui/feed.ts");
const { NO_CHECK_INS } = await import("../src/contract.ts");
const { forgetReads, keepRead, readText } = await import("../src/ui/reads.ts");
const { HostProvider } = await import("../src/ui/host.tsx");
const { FactoryPage } = await import("../src/ui/factory-page.tsx");

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = T0 + 10 * DAY;

function snapshot(overrides) {
  return {
    now: NOW,
    threads: [],
    activities: new Map(),
    desks: new Map(),
    projectNames: new Map([["proj_npi", "npi-manager"]]),
    hostNames: new Map(),
    trail: new Map(),
    openDecisions: [],
    blockedKeys: new Set(),
    blockedNotes: new Map(),
    prs: new Map(),
    taskLabels: new Map(),
    ...overrides,
  };
}

/** A standing coordinator: eight children over three days. */
function coordinator(id, { start, ...root }) {
  return [
    thread(id, { title: `Merge queue ${id}`, createdAt: start - HOUR, ...root }),
    ...Array.from({ length: 8 }, (_, n) => thread(`${id}_item${n}`, { parentId: id, title: `Merge PR ${id} ${n}`, createdAt: start + n * 9 * HOUR })),
  ];
}

function run(rootId, overrides = {}) {
  return {
    rootId,
    title: rootId,
    taskKey: null,
    projectId: "proj_npi",
    projectName: "npi-manager",
    hostLabel: "Mac mini",
    startedAt: NOW - DAY,
    lastActiveAt: NOW - HOUR,
    lastEventAt: NOW - HOUR,
    starter: { kind: "outside", label: "Outside intake" },
    status: "complete",
    statusReason: null,
    since: null,
    failedAt: null,
    endedAt: null,
    threadCount: 1,
    stage: null,
    pr: null,
    workItems: null,
    partOf: null,
    outcome: "ended",
    reviewRounds: 0,
    seats: [],
    branch: null,
    requestedBy: null,
    live: null,
    ...overrides,
  };
}

function pr(number, overrides = {}) {
  return {
    repo: "canapa-labs/canapa",
    number,
    title: `Contributor PR ${number}`,
    url: `https://github.com/Canapa-Labs/Canapa/pull/${number}`,
    state: "open",
    review: "review_required",
    checks: "passing",
    headSha: null,
    author: "avery",
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 30 * MIN,
    endedAt: null,
    inWindow: true,
    run: null,
    summary: "missing",
    ...overrides,
  };
}

function contributors(prs = [], issues = [], threads = []) {
  return {
    now: NOW,
    people: [
      { id: "avery", name: "Avery Lane", githubLogin: "avery", discord: null, threads, prs, issues, openPrs: prs.length, overLimit: false, needsYou: 0, lastActiveAt: NOW },
    ],
    github: { state: "ok", readAt: NOW, reason: null, repos: ["canapa-labs/canapa"], windowDays: 30, truncated: [] },
    discord: { state: "ok", readAt: NOW, reason: null },
    openPrLimit: 3,
    owner: { logins: ["peter"], from: "setting" },
    readAt: NOW,
  };
}

test("a standing coordinator is live only while its own thread works or moved in the last hour", () => {
  resetSeq();
  const working = coordinator("thr_live", { start: NOW - 4 * DAY, status: "active" });
  const idle = coordinator("thr_idle", { start: NOW - 9 * DAY });
  const archived = coordinator("thr_gone", { start: NOW - 9 * DAY, status: "active", archivedAt: NOW - DAY });
  const runs = listRuns(buildIndex(snapshot({ threads: [...working, ...idle, ...archived] })));
  const live = (id) => runs.find((entry) => entry.rootId === id)?.live;
  assert.equal(live("thr_live"), true);
  assert.equal(live("thr_idle"), false, "a coordinator whose own thread has not moved for days is retired");
  assert.notEqual(live("thr_gone"), true, "an archived coordinator is never live");
  assert.equal(live("thr_live_item0"), null, "a work item is not a coordinator");
});

test("the list reads newest activity first, with only the live coordinator, and Failed and Blocked are no exception", () => {
  const runs = [
    run("thr_old_failed", { status: "failed", since: NOW - 5 * DAY, lastEventAt: NOW - 5 * DAY }),
    run("thr_new_failed", { status: "failed", since: NOW - HOUR, lastEventAt: NOW - HOUR }),
    run("thr_running", { status: "running", lastEventAt: NOW }),
    run("thr_retired", { title: "Old merge queue", workItems: 40, live: false, lastEventAt: NOW - 3 * DAY, startedAt: NOW - 9 * DAY }),
    run("thr_queue", { title: "Merge queue", workItems: 8, live: true, lastEventAt: NOW - 2 * MIN, startedAt: NOW - 4 * DAY }),
    run("thr_item", { status: "running", partOf: { rootId: "thr_queue", title: "Merge queue" }, lastEventAt: NOW - 10 * MIN }),
  ];
  const rows = buildFeed(runs, null);
  assert.deepEqual(
    rows.map((row) => row.key),
    ["run:thr_running", "coordinator:thr_queue", "run:thr_item", "run:thr_new_failed", "run:thr_old_failed"],
  );
  assert.deepEqual(
    filterFeed(rows, { who: "all", status: "failed", query: "", range: null }).map((row) => row.key),
    ["run:thr_new_failed", "run:thr_old_failed"],
    "a status filter hides the coordinator and keeps newest first",
  );
});

test("contributors' pull requests, issues and Discord requests join the list; one a run here made shows once, as its run", () => {
  const runs = [run("thr_mine", { lastEventAt: NOW - 3 * HOUR }), run("thr_discord", { requestedBy: { name: "Avery Lane", githubLogin: "avery", via: "discord" }, lastEventAt: NOW - 2 * HOUR })];
  const view = contributors(
    [
      pr(10),
      pr(11, { state: "merged", updatedAt: NOW - 5 * HOUR, endedAt: NOW - 5 * HOUR }),
      pr(12, { run: { rootId: "thr_discord", title: "thr_discord", status: "complete" }, summary: "run" }),
      pr(13, { checks: "failing", updatedAt: NOW - 6 * HOUR }),
    ],
    [{ repo: "canapa-labs/canapa", number: 20, title: "Labels print blank", url: "https://github.com/Canapa-Labs/Canapa/issues/20", state: "open", author: "avery", createdAt: NOW - DAY, updatedAt: NOW - 4 * HOUR, inWindow: true }],
  );
  const rows = buildFeed(runs, view);
  assert.deepEqual(rows.map((row) => row.key), ["pr:canapa-labs/canapa#10", "run:thr_discord", "run:thr_mine", "issue:canapa-labs/canapa#20", "pr:canapa-labs/canapa#11", "pr:canapa-labs/canapa#13"]);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  assert.equal(byKey.get("pr:canapa-labs/canapa#10").source, "GitHub · Avery Lane");
  assert.equal(byKey.get("run:thr_discord").source, "Discord · Avery Lane");
  assert.equal(byKey.get("run:thr_mine").source, "BB");

  assert.equal(prStatus(pr(1)), "waiting", "ready for your review");
  assert.equal(prStatus(pr(1, { state: "draft" })), "running");
  assert.equal(prStatus(pr(1, { checks: "failing" })), "failed");
  assert.equal(prStatus(pr(1, { review: "changes_requested" })), "blocked");
  assert.equal(prStatus(pr(1, { state: "merged" })), "complete");

  const mine = filterFeed(rows, { who: "mine", status: null, query: "", range: null });
  const others = filterFeed(rows, { who: "others", status: null, query: "", range: null });
  const everyone = filterFeed(rows, { who: "all", status: null, query: "", range: null });
  assert.ok(others.length > 0 && others.every((row) => !row.mine), "Others is only what Mine leaves out");
  assert.deepEqual(
    [...mine, ...others].map((row) => row.key).sort(),
    everyone.map((row) => row.key).sort(),
    "Mine and Others together are All",
  );
  assert.deepEqual(mine.map((row) => row.key), ["run:thr_mine"], "Mine is what you started");
  assert.deepEqual(
    filterFeed(rows, { who: "all", status: "complete", query: "", range: null }).map((row) => row.key),
    ["run:thr_discord", "run:thr_mine", "pr:canapa-labs/canapa#11"],
    "an issue has no run status, so a status filter leaves it out",
  );
  assert.deepEqual(filterFeed(rows, { who: "all", status: null, query: "avery", range: null }).length, 5, "the search matches the person");
  assert.deepEqual(Object.fromEntries(feedCounts(filterFeed(rows, { who: "all", status: null, query: "", range: null }))), { waiting: 1, complete: 3, failed: 1 });
});

test("the date range keeps what was active in it", () => {
  const runs = [
    run("thr_today", { startedAt: NOW - 2 * HOUR, lastEventAt: NOW - HOUR }),
    run("thr_week", { startedAt: NOW - 6 * DAY, lastEventAt: NOW - 5 * DAY }),
    run("thr_spans", { startedAt: NOW - 9 * DAY, lastEventAt: NOW - 3 * HOUR }),
  ];
  const rows = buildFeed(runs, null);
  const day = { since: NOW - DAY, until: NOW };
  assert.deepEqual(filterFeed(rows, { who: "all", status: null, query: "", range: day }).map((row) => row.key), ["run:thr_today", "run:thr_spans"]);
  const before = { since: NOW - 7 * DAY, until: NOW - 4 * DAY };
  assert.deepEqual(filterFeed(rows, { who: "all", status: null, query: "", range: before }).map((row) => row.key), ["run:thr_spans", "run:thr_week"], "a run counts when its span overlaps the range");
});

test("a last-N-days range has no end, so a run that starts after the page's clock still shows", () => {
  const clock = NOW - 30_000;
  const fresh = buildFeed([run("thr_fresh", { startedAt: NOW, lastEventAt: NOW })], null);
  assert.deepEqual(filterFeed(fresh, { who: "all", status: null, query: "", range: listBounds("7d", clock) }).map((row) => row.key), ["run:thr_fresh"]);
  const between = listBounds("2026-12-01..2026-12-03", clock);
  assert.equal(between.until, Date.parse("2026-12-04T00:00:00.000Z"), "a range between dates still ends");
});

const textOf = (html) => html.replace(/<[^>]+>/g, " ").replace(/&[#a-z0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

function renderRuns(subPath = "") {
  forgetReads();
  // The page reads the real clock.
  const now = Date.now();
  const runsView = {
    runs: [
      run("thr_running", { title: "Fix the ingest", status: "running", startedAt: now - HOUR, lastEventAt: now - 5 * MIN }),
      run("thr_retired", { title: "Old merge queue", workItems: 40, live: false, startedAt: now - 9 * DAY, lastEventAt: now - 3 * DAY }),
    ],
    checkIns: NO_CHECK_INS,
    sources: { indexedAt: NOW, threads: 2, pendingThreads: 0, unavailable: [] },
  };
  for (const [key, value] of Object.entries({ runs_list: runsView, contributors_list: contributors([pr(10, { createdAt: now - DAY, updatedAt: now - 2 * HOUR })]) })) keepRead(key, { value, text: readText(value) });
  const host = { useChanged() {}, go: () => {}, runsList: () => new Promise(() => {}), contributorsList: () => new Promise(() => {}) };
  const html = renderToStaticMarkup(createElement(HostProvider, { value: host }, createElement(FactoryPage, { subPath })));
  return { html, text: textOf(html) };
}

test("Runs is one tab with one filter row: Mine or All, one Show menu, a date range and the search", () => {
  const { html, text } = renderRuns();
  assert.doesNotMatch(html, />Contributors</, "Contributors is no longer a tab of its own");
  assert.match(html, /role="group" aria-label="Whose work"/);
  assert.match(text, /Mine .*All/);
  assert.match(html, /aria-label="Show"[^>]*>(<[^>]+>)*All runs/, "one Show menu, on All runs");
  assert.doesNotMatch(html, /rounded-full border px-3/, "no filter pills");
  assert.match(html, /class="relative min-w-24 flex-1"/, "the search takes the rest of the one row");
  assert.match(html, /aria-label="Date range"/);
  assert.match(html, /aria-label="Search runs"/);
  assert.doesNotMatch(text, /Started by|Any machine/, "the Started by and Machine menus are gone");
  assert.doesNotMatch(text, /Old merge queue/, "a retired coordinator is not listed");
  assert.match(text, /Contributor PR 10 .*GitHub · Avery Lane/, "a contributor's pull request is a row with its source");
  assert.match(text, /Fix the ingest .*BB .*5 min ago/, "a row: its title, its source and when it last moved");
});

test("the old Contributors path lands on the one Runs tab", () => {
  const { html } = renderRuns("contributors");
  assert.match(html, /aria-label="Search runs"/);
  assert.match(html, /aria-current="page"[^>]*>Runs</);
});
