// The GitHub read behind Contributors (NM-3477): one fixed GraphQL query per
// repository, read in the background, parsed here. A reply that does not
// parse is an unavailable read, never an empty one.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
const { GITHUB_DETAIL_QUERY, GITHUB_FAILURES, GITHUB_QUERY, classifyGhFailure, githubArgs, githubDetailArgs, parseGithubLogins, parseGithubRepos, parseGithubSearch, reposFromUrls, searchStrings } = await import("../src/github.ts");

const T = Date.parse("2026-12-09T12:00:00.000Z");
const SINCE = "2026-11-09";
const iso = (ms) => new Date(ms).toISOString();

function pr(number, overrides = {}) {
  return {
    __typename: "PullRequest",
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/web/pull/${number}`,
    state: "OPEN",
    isDraft: false,
    reviewDecision: null,
    createdAt: iso(T - 3_600_000),
    updatedAt: iso(T - 60_000),
    author: { login: "Avery-Lane" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    ...overrides,
  };
}
function issue(number, overrides = {}) {
  return { __typename: "Issue", number, title: `Issue ${number}`, url: `https://github.com/acme/web/issues/${number}`, state: "OPEN", createdAt: iso(T - 7_200_000), updatedAt: iso(T - 120_000), author: { login: "avery-lane" }, ...overrides };
}
/** GitHub's answer: the window's searches, and the open search, which holds whatever of them is open. */
const reply = (prs, issues, extra = {}) => {
  const open = [...prs, ...issues].filter((node) => node.state === "OPEN");
  return JSON.stringify({ data: { viewer: { login: "Owner-Login" }, prs: { issueCount: prs.length, nodes: prs }, issues: { issueCount: issues.length, nodes: issues }, open: { issueCount: open.length, nodes: open }, ...extra } });
};

test("the search strings name one repository, its kind and the window's first day", () => {
  assert.deepEqual(searchStrings("acme/web", "2026-11-09"), {
    prs: "repo:acme/web is:pr updated:>=2026-11-09 sort:updated-desc",
    issues: "repo:acme/web is:issue updated:>=2026-11-09 sort:updated-desc",
    open: "repo:acme/web is:open sort:updated-desc",
  });
  const args = githubArgs("acme/web", "2026-11-09");
  assert.equal(args[0], "api");
  assert.equal(args[1], "graphql");
  assert.ok(args.includes(`query=${GITHUB_QUERY}`));
  assert.ok(args.includes("prs=repo:acme/web is:pr updated:>=2026-11-09 sort:updated-desc"));
  assert.throws(() => githubArgs("acme/web; rm -rf /", "2026-11-09"));
  assert.throws(() => githubArgs("acme/web", "yesterday"));
});

test("pull requests read their state, draft, review decision and checks; logins are lowercased", () => {
  const parsed = parseGithubSearch("acme/web", SINCE, reply(
    [
      pr(1),
      pr(2, { isDraft: true, commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] } }),
      pr(3, { state: "MERGED", reviewDecision: "APPROVED" }),
      pr(4, { state: "CLOSED", reviewDecision: "CHANGES_REQUESTED", commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } }),
      pr(5, { reviewDecision: "REVIEW_REQUIRED", commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }),
    ],
    [issue(10), issue(11, { state: "CLOSED" })],
  ));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.viewer, "owner-login");
  assert.deepEqual(parsed.prs.map((entry) => [entry.number, entry.state, entry.review, entry.checks, entry.author]), [
    [1, "open", "none", "passing", "avery-lane"],
    [2, "draft", "none", "pending", "avery-lane"],
    [3, "merged", "approved", "passing", "avery-lane"],
    [4, "closed", "changes_requested", "failing", "avery-lane"],
    [5, "open", "review_required", "none", "avery-lane"],
  ]);
  assert.equal(parsed.prs[0].repo, "acme/web");
  assert.equal(parsed.prs[0].updatedAt, T - 60_000);
  assert.deepEqual(parsed.issues.map((entry) => [entry.number, entry.state]), [[10, "open"], [11, "closed"]]);
  assert.equal(parsed.truncated, false);
});

test("a deleted author (no login) is dropped, and a capped search says it was cut", () => {
  const parsed = parseGithubSearch("acme/web", SINCE, JSON.stringify({ data: { viewer: { login: "o" }, prs: { issueCount: 140, nodes: [pr(1, { author: null })] }, issues: { issueCount: 0, nodes: [] }, open: { issueCount: 0, nodes: [] } } }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.prs.length, 0);
  assert.equal(parsed.truncated, true);
});

test("a reply that is not the expected shape, or carries errors, is a failed read with a fixed reason; GitHub's text is detail for the log", () => {
  assert.equal(parseGithubSearch("acme/web", SINCE, "").failure, "failed");
  assert.equal(parseGithubSearch("acme/web", SINCE, "{\"metrics\": 1}").failure, "failed");
  const errors = parseGithubSearch("acme/web", SINCE, JSON.stringify({ errors: [{ message: "Could not resolve to a Repository MARKER-7f3a" }] }));
  assert.deepEqual([errors.ok, errors.failure], [false, "failed"]);
  assert.match(errors.detail, /MARKER-7f3a/);
  assert.ok(!("reason" in errors), "no free text a page could show");
  const limited = parseGithubSearch("acme/web", SINCE, JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user MARKER-7f3a" }] }));
  assert.equal(limited.failure, "rate_limited");
});

test("a failed gh run maps to one of four fixed reasons, none of which repeats what gh printed", () => {
  const run = (stderr, extra = {}) => classifyGhFailure({ code: 1, stderr, timedOut: false, ...extra });
  assert.equal(run("", { timedOut: true, code: null }), "timed_out");
  assert.equal(run("To get started with GitHub CLI, please run:  gh auth login"), "not_signed_in");
  assert.equal(run("gh: not logged in to any hosts"), "not_signed_in");
  assert.equal(run("HTTP 401: Bad credentials (https://api.github.com/graphql)"), "not_signed_in");
  assert.equal(run("GraphQL: API rate limit exceeded for user ID 1"), "rate_limited");
  assert.equal(run("HTTP 403: You have exceeded a secondary rate limit"), "rate_limited");
  assert.equal(run("MARKER-7f3a something else broke"), "failed");
  assert.deepEqual(Object.keys(GITHUB_FAILURES).sort(), ["failed", "not_signed_in", "rate_limited", "timed_out"]);
  for (const text of Object.values(GITHUB_FAILURES)) assert.ok(!text.includes("MARKER"));
});

test("the read cannot write: one constant query document, no mutation, and only gh api graphql with its three variables", () => {
  assert.match(GITHUB_QUERY.trimStart(), /^query\(/);
  assert.doesNotMatch(GITHUB_QUERY, /\b(mutation|subscription)\b/i);
  // GraphQL takes only POST; what keeps it read-only is that the document is this constant query.
  const args = githubArgs("acme/web", "2026-11-09");
  assert.deepEqual(args.slice(0, 2), ["api", "graphql"]);
  const rest = args.slice(2);
  assert.equal(rest.length, 8);
  const fields = [];
  for (let index = 0; index < rest.length; index += 2) {
    assert.equal(rest[index], "-f", "only -f fields: no --method, -X, --input or -F");
    fields.push(rest[index + 1].slice(0, rest[index + 1].indexOf("=")));
  }
  assert.deepEqual(fields, ["query", "prs", "issues", "open"]);
  assert.equal(rest[1], `query=${GITHUB_QUERY}`);
  // The host worker spawns gh in one place, only with these two argument builders.
  const host = readFileSync(new URL("../host.ts", import.meta.url), "utf8");
  assert.equal((host.match(/spawn\("gh"/g) ?? []).length, 1);
  assert.deepEqual([...host.matchAll(/runGh\((\w+)\(/g)].map((match) => match[1]).sort(), ["githubArgs", "githubDetailArgs"]);
});

test("the detail read is one more constant query: one pull request by owner, name and number, bounded checks and comments, never a mutation", () => {
  assert.match(GITHUB_DETAIL_QUERY.trimStart(), /^query\(/);
  assert.doesNotMatch(GITHUB_DETAIL_QUERY, /\b(mutation|subscription)\b/i);
  assert.match(GITHUB_DETAIL_QUERY, /contexts\(first: 50\)/);
  assert.match(GITHUB_DETAIL_QUERY, /comments\(last: 30\)/);
  assert.match(GITHUB_DETAIL_QUERY, /\.\.\. on CheckRun \{[^}]*detailsUrl/);
  assert.match(GITHUB_DETAIL_QUERY, /\.\.\. on StatusContext \{[^}]*targetUrl/);
  assert.deepEqual(githubDetailArgs("acme/web", 2868), ["api", "graphql", "-f", `query=${GITHUB_DETAIL_QUERY}`, "-f", "owner=acme", "-f", "name=web", "-F", "number=2868"]);
  for (const [repo, number] of [["acme/web; rm -rf /", 1], ["acme", 1], ["acme/web", 0], ["acme/web", 1.5], ["acme/web", -3], ["acme/web", 1e12], ["acme/web", "@/etc/passwd"]]) {
    assert.throws(() => githubDetailArgs(repo, number), `${repo} ${number}`);
  }
  // Comment bodies stay out of the search: 200 results with their comments could pass the output cap.
  assert.doesNotMatch(GITHUB_QUERY, /comments|body/);
});

test("each pull request carries its head commit's SHA; a malformed one is null", () => {
  const parsed = parseGithubSearch("acme/web", SINCE, reply([pr(1, { headRefOid: "a".repeat(40) }), pr(2, { headRefOid: "nope" }), pr(3)], []));
  assert.deepEqual(parsed.prs.map((entry) => [entry.number, entry.headSha]), [[1, "a".repeat(40)], [2, null], [3, null]]);
  assert.match(GITHUB_QUERY, /headRefOid/);
});

test("open pull requests and issues count whatever their age: the open search adds those last updated before the window", () => {
  const old = Date.parse("2026-09-01T00:00:00.000Z");
  const parsed = parseGithubSearch("acme/web", SINCE, JSON.stringify({
    data: {
      viewer: { login: "o" },
      prs: { issueCount: 1, nodes: [pr(1)] },
      issues: { issueCount: 0, nodes: [] },
      open: { issueCount: 3, nodes: [pr(1), pr(2, { updatedAt: iso(old) }), issue(9, { updatedAt: iso(old) })] },
    },
  }));
  assert.deepEqual(parsed.prs.map((entry) => [entry.number, entry.inWindow]), [[1, true], [2, false]]);
  assert.deepEqual(parsed.issues.map((entry) => [entry.number, entry.inWindow]), [[9, false]]);
});

test("a merged or closed pull request carries when it merged or closed", () => {
  const parsed = parseGithubSearch("acme/web", SINCE, reply([pr(3, { state: "MERGED", mergedAt: iso(T - 3_600_000), closedAt: iso(T - 3_600_000) }), pr(4, { state: "CLOSED", mergedAt: null, closedAt: iso(T - 7_200_000) }), pr(5)], []));
  assert.deepEqual(parsed.prs.map((entry) => [entry.number, entry.endedAt]), [[3, T - 3_600_000], [4, T - 7_200_000], [5, null]]);
});

test("the owner setting takes GitHub logins, lowercased, and refuses anything else", () => {
  assert.deepEqual(parseGithubLogins(" Peter-Kim, peterkim2\npeter-kim "), { ok: true, logins: ["peter-kim", "peterkim2"] });
  assert.deepEqual(parseGithubLogins(""), { ok: true, logins: [] });
  assert.equal(parseGithubLogins("@peter").ok, false);
  assert.equal(parseGithubLogins("acme/web").ok, false);
});

test("the repository setting takes owner/name pairs and refuses anything else", () => {
  assert.deepEqual(parseGithubRepos(" acme/web,\nacme/Admin-Tools  acme/web "), { ok: true, repos: ["acme/web", "acme/admin-tools"] });
  assert.deepEqual(parseGithubRepos(""), { ok: true, repos: [] });
  assert.equal(parseGithubRepos("acme").ok, false);
  assert.equal(parseGithubRepos("https://github.com/acme/web").ok, false);
});

test("with no repositories set, the ones the runs' pull requests live in are read", () => {
  assert.deepEqual(reposFromUrls(["https://github.com/Acme/Web/pull/4", "https://github.com/acme/web/pull/9", "https://github.com/acme/tools/pull/1", "https://gitlab.com/x/y/merge_requests/1", "nonsense"]), ["acme/web", "acme/tools"]);
});

test("inside the window is the item's own update time, never which search returned it: a capped window search leaves open work to the open search", () => {
  const owner = Array.from({ length: 100 }, (_, index) => pr(1000 + index, { author: { login: "owner" }, updatedAt: iso(T - 86_400_000) }));
  const fifteenDays = iso(T - 15 * 86_400_000);
  const parsed = parseGithubSearch("acme/web", SINCE, JSON.stringify({
    data: {
      viewer: { login: "owner" },
      prs: { issueCount: 140, nodes: owner },
      issues: { issueCount: 0, nodes: [] },
      open: { issueCount: 3, nodes: [pr(7, { author: { login: "alice" }, updatedAt: fifteenDays }), issue(8, { author: { login: "alice" }, updatedAt: fifteenDays }), pr(9, { updatedAt: iso(Date.parse("2026-09-01T00:00:00.000Z")) })] },
    },
  }));
  const byNumber = new Map([...parsed.prs, ...parsed.issues].map((entry) => [entry.number, entry.inWindow]));
  assert.equal(byNumber.get(7), true, "an open PR updated 15 days ago is inside 30 days");
  assert.equal(byNumber.get(8), true, "so is an issue");
  assert.equal(byNumber.get(9), false, "one last updated in September is not");
  assert.equal(parsed.truncated, true);
});

test("a node's kind is its own __typename, never the search it came from; a node without one is dropped", () => {
  const { __typename: _drop, ...untyped } = issue(21);
  const parsed = parseGithubSearch("acme/web", SINCE, JSON.stringify({
    data: {
      viewer: { login: "o" },
      prs: { issueCount: 1, nodes: [issue(20)] },
      issues: { issueCount: 0, nodes: [] },
      open: { issueCount: 1, nodes: [untyped] },
    },
  }));
  assert.deepEqual(parsed.prs.map((entry) => entry.number), []);
  assert.deepEqual(parsed.issues.map((entry) => entry.number), [20]);
});
