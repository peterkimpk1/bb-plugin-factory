// The GitHub read behind Contributors (NM-3477): one fixed GraphQL query per
// repository, read in the background, parsed here. A reply that does not
// parse is an unavailable read, never an empty one.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { GITHUB_QUERY, githubArgs, parseGithubRepos, parseGithubSearch, reposFromUrls, searchStrings } = await import("../src/github.ts");

const T = Date.parse("2026-12-09T12:00:00.000Z");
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
const reply = (prs, issues, extra = {}) =>
  JSON.stringify({ data: { viewer: { login: "Owner-Login" }, prs: { issueCount: prs.length, nodes: prs }, issues: { issueCount: issues.length, nodes: issues }, ...extra } });

test("the search strings name one repository, its kind and the window's first day", () => {
  assert.deepEqual(searchStrings("acme/web", "2026-11-09"), {
    prs: "repo:acme/web is:pr updated:>=2026-11-09 sort:updated-desc",
    issues: "repo:acme/web is:issue updated:>=2026-11-09 sort:updated-desc",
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
  const parsed = parseGithubSearch("acme/web", reply(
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
  const parsed = parseGithubSearch("acme/web", JSON.stringify({ data: { viewer: { login: "o" }, prs: { issueCount: 140, nodes: [pr(1, { author: null })] }, issues: { issueCount: 0, nodes: [] } } }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.prs.length, 0);
  assert.equal(parsed.truncated, true);
});

test("a reply that is not the expected shape, or carries errors, is a failed read", () => {
  assert.equal(parseGithubSearch("acme/web", "").ok, false);
  assert.equal(parseGithubSearch("acme/web", "{\"metrics\": 1}").ok, false);
  const errors = parseGithubSearch("acme/web", JSON.stringify({ errors: [{ message: "Could not resolve to a Repository" }] }));
  assert.equal(errors.ok, false);
  assert.match(errors.reason, /Could not resolve/);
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
