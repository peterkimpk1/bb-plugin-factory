// The GitHub read behind Contributors (NM-3477). The host worker runs `gh`
// with exactly these arguments, never through a shell; the background
// service parses the reply here. One read per repository and window: up to
// 100 pull requests and 100 issues updated since the window's first day, and
// up to 100 that are open whatever their age (an open count is state, not
// activity), each with its author, state and, for a pull request, draft,
// review decision, head commit SHA and checks, and when it merged or closed.
// A second read takes one open pull request a contributor made without a run
// on this BB (NM-3732): its head commit's hosted checks with their links, and
// its description and latest comments for verification receipts and
// screenshots. Comment bodies stay out of the search: 200 results with their
// comments could pass the worker's output cap, while one pull request's 30
// comments cannot. Read-only: two constant GraphQL queries, never a mutation.
// GitHub's GraphQL endpoint takes only POST, so `gh api graphql -f` posts
// them. A failed read is one of four fixed reasons; what gh or GitHub said
// goes to the log only.
import { z } from "zod";
import type { GithubIssue, GithubPr, PrCheck, PrDetailRead, PrReceiptRead, PrScreenshot } from "./contract";
import { GITHUB_FAILURES, type GithubFailure } from "./github-failures";
import { DETAIL_CHECKS, DETAIL_COMMENTS, RECEIPTS_MAX, SCREENSHOTS_MAX, SHA_PATTERN, checkOutcome, compareChecks, linkHref, parseReceiptComment, screenshotsIn, tidyText } from "./pr-detail";

export { GITHUB_FAILURES, type GithubFailure };

/** "owner/name", as GitHub allows them. */
export const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** Nodes per search; GitHub's own cap for one page. */
export const GITHUB_PAGE = 100;

const PR_FIELDS = "number title url state isDraft reviewDecision createdAt updatedAt mergedAt closedAt headRefOid author { login } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";
const ISSUE_FIELDS = "number title url state createdAt updatedAt author { login }";
export const GITHUB_QUERY = `query($prs: String!, $issues: String!, $open: String!) {
  viewer { login }
  prs: search(query: $prs, type: ISSUE, first: ${GITHUB_PAGE}) {
    issueCount
    nodes { __typename ... on PullRequest { ${PR_FIELDS} } }
  }
  issues: search(query: $issues, type: ISSUE, first: ${GITHUB_PAGE}) {
    issueCount
    nodes { __typename ... on Issue { ${ISSUE_FIELDS} } }
  }
  open: search(query: $open, type: ISSUE, first: ${GITHUB_PAGE}) {
    issueCount
    nodes { __typename ... on PullRequest { ${PR_FIELDS} } ... on Issue { ${ISSUE_FIELDS} } }
  }
}`;

export function searchStrings(repo: string, since: string): { prs: string; issues: string; open: string } {
  return {
    prs: `repo:${repo} is:pr updated:>=${since} sort:updated-desc`,
    issues: `repo:${repo} is:issue updated:>=${since} sort:updated-desc`,
    open: `repo:${repo} is:open sort:updated-desc`,
  };
}

/** A gh run that did not succeed, by what it printed. Only the kind leaves this function. */
export function classifyGhFailure(result: { code: number | null; stderr: string; timedOut: boolean }): GithubFailure {
  if (result.timedOut) return "timed_out";
  if (/rate limit/i.test(result.stderr)) return "rate_limited";
  if (/gh auth login|not logged in|HTTP 401|bad credentials|authentication required/i.test(result.stderr)) return "not_signed_in";
  return "failed";
}

/** The `gh` arguments for one repository's read. Refuses anything but a repository name and a day. */
export function githubArgs(repo: string, since: string): string[] {
  if (!REPO_PATTERN.test(repo)) throw new Error(`Not a GitHub repository: ${repo}`);
  if (!DAY_PATTERN.test(since)) throw new Error(`Not a day: ${since}`);
  const search = searchStrings(repo, since);
  return ["api", "graphql", "-f", `query=${GITHUB_QUERY}`, "-f", `prs=${search.prs}`, "-f", `issues=${search.issues}`, "-f", `open=${search.open}`];
}

/** The first day of a window of `days` ending at `now`, as GitHub's search reads it (UTC). */
export function windowStart(now: number, days: number): string {
  return new Date(now - days * 24 * 60 * 60_000).toISOString().slice(0, 10);
}

const author = z.object({ login: z.string() }).nullable().catch(null);
const prNode = z.object({
  __typename: z.literal("PullRequest"),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean().catch(false),
  reviewDecision: z.string().nullable().catch(null),
  createdAt: z.string(),
  updatedAt: z.string(),
  mergedAt: z.string().nullable().catch(null),
  closedAt: z.string().nullable().catch(null),
  headRefOid: z.string().regex(SHA_PATTERN).nullable().catch(null),
  author,
  commits: z
    .object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable().catch(null) }) })).catch([]) })
    .nullable()
    .catch(null),
});
const issueNode = z.object({ __typename: z.literal("Issue"), number: z.number(), title: z.string(), url: z.string(), state: z.enum(["OPEN", "CLOSED"]), createdAt: z.string(), updatedAt: z.string(), author });
const replySchema = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
    prs: z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) }),
    issues: z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) }),
    open: z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) }),
  }),
});

/** A pull request as the read gives it, before Contributors joins it to a run. */
export type GithubPrRead = Omit<GithubPr, "run" | "summary">;
export type GithubRead =
  | { ok: true; viewer: string; prs: GithubPrRead[]; issues: GithubIssue[]; truncated: boolean }
  /** `detail` is for the service's log, never a page or an RPC. */
  | { ok: false; failure: GithubFailure; detail: string };

const REVIEW: Record<string, GithubPr["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", REVIEW_REQUIRED: "review_required" };
function checksOf(state: string | null): GithubPr["checks"] {
  if (state === null) return "none";
  if (state === "SUCCESS") return "passing";
  if (state === "FAILURE" || state === "ERROR") return "failing";
  return "pending";
}

type Failed = { ok: false; failure: GithubFailure; detail: string };
/** gh's stdout as JSON, or a failed read: not JSON, or GitHub's `errors` (whose text is for the log only). */
function replyJson(stdout: string): { ok: true; value: unknown } | Failed {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { ok: false, failure: "failed", detail: stdout.trim() === "" ? "gh printed nothing" : "gh printed something other than JSON" };
  }
  const errors = z.object({ errors: z.array(z.object({ type: z.string().optional(), message: z.string().catch("") })).min(1) }).safeParse(json);
  if (errors.success) {
    const limited = errors.data.errors.some((error) => error.type === "RATE_LIMITED" || /rate limit/i.test(error.message));
    return { ok: false, failure: limited ? "rate_limited" : "failed", detail: errors.data.errors.map((error) => error.message).join("; ").slice(0, 500) };
  }
  return { ok: true, value: json };
}

/**
 * One repository's reply for the window starting on `since` (YYYY-MM-DD,
 * UTC). Anything but the expected shape is a failed read. What an item is,
 * and whether it is inside the window, come from the item itself (its
 * `__typename`, its `updatedAt`), never from which search returned it: a
 * window search capped at 100 leaves recent open work to the open search.
 */
export function parseGithubSearch(repo: string, since: string, stdout: string): GithubRead {
  const windowStartMs = Date.parse(`${since}T00:00:00.000Z`);
  const json = replyJson(stdout);
  if (!json.ok) return json;
  const reply = replySchema.safeParse(json.value);
  if (!reply.success) return { ok: false, failure: "failed", detail: "GitHub's reply was not the expected shape" };
  const { viewer, prs, issues, open } = reply.data.data;
  const parsedPrs = new Map<string, GithubPrRead>();
  const parsedIssues = new Map<string, GithubIssue>();
  const addPr = (node: unknown) => {
    const pr = prNode.safeParse(node);
    if (!pr.success || pr.data.author === null || parsedPrs.has(pr.data.url)) return;
    const { data } = pr;
    const ended = data.state === "MERGED" ? data.mergedAt : data.state === "CLOSED" ? data.closedAt : null;
    parsedPrs.set(data.url, {
      repo,
      number: data.number,
      title: data.title,
      url: data.url,
      state: data.state === "MERGED" ? "merged" : data.state === "CLOSED" ? "closed" : data.isDraft ? "draft" : "open",
      review: REVIEW[data.reviewDecision ?? ""] ?? "none",
      checks: checksOf(data.commits?.nodes.at(-1)?.commit.statusCheckRollup?.state ?? null),
      headSha: data.headRefOid,
      author: data.author!.login.toLowerCase(),
      createdAt: Date.parse(data.createdAt),
      updatedAt: Date.parse(data.updatedAt),
      endedAt: ended === null ? null : Date.parse(ended),
      inWindow: Date.parse(data.updatedAt) >= windowStartMs,
    });
  };
  const addIssue = (node: unknown) => {
    const issue = issueNode.safeParse(node);
    if (!issue.success || issue.data.author === null || parsedIssues.has(issue.data.url)) return;
    const { data } = issue;
    parsedIssues.set(data.url, {
      repo,
      number: data.number,
      title: data.title,
      url: data.url,
      state: data.state === "OPEN" ? "open" : "closed",
      author: data.author!.login.toLowerCase(),
      createdAt: Date.parse(data.createdAt),
      updatedAt: Date.parse(data.updatedAt),
      inWindow: Date.parse(data.updatedAt) >= windowStartMs,
    });
  };
  // Every node says what it is; one that does not is dropped rather than guessed from its search.
  for (const node of [...prs.nodes, ...issues.nodes, ...open.nodes]) {
    const kind = z.object({ __typename: z.string() }).safeParse(node);
    if (!kind.success) continue;
    if (kind.data.__typename === "PullRequest") addPr(node);
    else if (kind.data.__typename === "Issue") addIssue(node);
  }
  return {
    ok: true,
    viewer: viewer.login.toLowerCase(),
    prs: [...parsedPrs.values()],
    issues: [...parsedIssues.values()],
    truncated: prs.issueCount > prs.nodes.length || issues.issueCount > issues.nodes.length || open.issueCount > open.nodes.length,
  };
}

/** A GitHub login: letters, digits and single hyphens, up to 39. */
export const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** The owner setting: GitHub logins separated by commas, spaces or lines; lowercased, each once. */
export function parseGithubLogins(value: string): { ok: true; logins: string[] } | { ok: false; problem: string } {
  const logins: string[] = [];
  for (const entry of value.split(/[\s,]+/).filter(Boolean)) {
    if (!LOGIN_PATTERN.test(entry)) return { ok: false, problem: `"${entry}" is not a GitHub login` };
    const login = entry.toLowerCase();
    if (!logins.includes(login)) logins.push(login);
  }
  return { ok: true, logins };
}

/** The repository setting: owner/name pairs separated by commas, spaces or lines; lowercased, each once. */
export function parseGithubRepos(value: string): { ok: true; repos: string[] } | { ok: false; problem: string } {
  const repos: string[] = [];
  for (const entry of value.split(/[\s,]+/).filter(Boolean)) {
    if (!REPO_PATTERN.test(entry)) return { ok: false, problem: `"${entry}" is not owner/name` };
    const repo = entry.toLowerCase();
    if (!repos.includes(repo)) repos.push(repo);
  }
  return { ok: true, repos };
}

/** The github.com repositories some pull request URLs live in, each once, in first-seen order. */
export function reposFromUrls(urls: Iterable<string>): string[] {
  const repos: string[] = [];
  for (const url of urls) {
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(url);
    if (match === null) continue;
    const repo = `${match[1]}/${match[2]}`.toLowerCase();
    if (REPO_PATTERN.test(repo) && !repos.includes(repo)) repos.push(repo);
  }
  return repos;
}

// ---------- one pull request in detail (NM-3732) ----------

export const GITHUB_DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number url headRefOid body
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: ${DETAIL_CHECKS}) { totalCount nodes { __typename ... on CheckRun { name status conclusion detailsUrl completedAt } ... on StatusContext { context state targetUrl createdAt } } } } } } }
      comments(last: ${DETAIL_COMMENTS}) { totalCount nodes { url createdAt updatedAt author { __typename login } body } }
    }
  }
}`;

/** The `gh` arguments for one pull request's detail. Refuses anything but a repository name and a pull request number. */
export function githubDetailArgs(repo: string, number: number): string[] {
  if (!REPO_PATTERN.test(repo)) throw new Error(`Not a GitHub repository: ${repo}`);
  if (!Number.isSafeInteger(number) || number < 1 || number > 999_999_999) throw new Error(`Not a pull request number: ${number}`);
  const [owner, name] = repo.split("/") as [string, string];
  // -F types the number for GraphQL's Int!; a validated integer cannot name a file.
  return ["api", "graphql", "-f", `query=${GITHUB_DETAIL_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`];
}

const time = (value: string | null | undefined): number | null => {
  const ms = Date.parse(value ?? "");
  return Number.isFinite(ms) ? ms : null;
};
const words = (value: string) => value.toLowerCase().replace(/_/g, " ");
const checkRunNode = z.object({
  __typename: z.literal("CheckRun"),
  name: z.string().min(1),
  status: z.string(),
  conclusion: z.string().nullable().catch(null),
  detailsUrl: z.string().nullable().catch(null),
  completedAt: z.string().nullable().catch(null),
});
const statusNode = z.object({
  __typename: z.literal("StatusContext"),
  context: z.string().min(1),
  state: z.string(),
  targetUrl: z.string().nullable().catch(null),
  createdAt: z.string().nullable().catch(null),
});
function checkOf(node: unknown): PrCheck | null {
  const run = checkRunNode.safeParse(node);
  if (run.success) {
    const { name, status, conclusion, detailsUrl, completedAt } = run.data;
    const done = status === "COMPLETED";
    return { name: tidyText(name, 120), kind: "check_run", outcome: checkOutcome(done ? (conclusion ?? "") : "PENDING"), state: words(done && conclusion !== null ? conclusion : status), url: linkHref(detailsUrl), at: time(completedAt) };
  }
  const status = statusNode.safeParse(node);
  if (status.success) {
    const { context, state, targetUrl, createdAt } = status.data;
    return { name: tidyText(context, 120), kind: "status", outcome: checkOutcome(state), state: words(state), url: linkHref(targetUrl), at: time(createdAt) };
  }
  return null;
}
const commentNode = z.object({
  url: z.string(),
  createdAt: z.string(),
  updatedAt: z.string().nullable().catch(null),
  author: z.object({ __typename: z.string().catch("User"), login: z.string().regex(LOGIN_PATTERN) }),
  body: z.string(),
});
const detailSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        headRefOid: z.string().regex(SHA_PATTERN).nullable().catch(null),
        body: z.string().nullable().catch(null),
        commits: z
          .object({
            nodes: z.array(
              z.object({
                commit: z.object({
                  statusCheckRollup: z.object({ contexts: z.object({ totalCount: z.number().catch(0), nodes: z.array(z.unknown()).catch([]) }).nullable().catch(null) }).nullable().catch(null),
                }),
              }),
            ),
          })
          .nullable()
          .catch(null),
        comments: z.object({ totalCount: z.number().catch(0), nodes: z.array(z.unknown()).catch([]) }).nullable().catch(null),
      }),
    }),
  }),
});

/**
 * One pull request's detail reply. The comment text itself is never kept:
 * only a receipt's status word and hex digests, and images on GitHub's
 * attachment hosts with clipped, redacted alt text. A check or comment that
 * does not parse is dropped; anything but the expected shape is a failed read.
 */
export function parseGithubDetail(stdout: string): { ok: true; read: PrDetailRead } | Failed {
  const json = replyJson(stdout);
  if (!json.ok) return json;
  const reply = detailSchema.safeParse(json.value);
  if (!reply.success) return { ok: false, failure: "failed", detail: "GitHub's reply was not the expected shape, or named no pull request" };
  const pr = reply.data.data.repository.pullRequest;
  const contexts = pr.commits?.nodes.at(-1)?.commit.statusCheckRollup?.contexts ?? null;
  const checks = (contexts?.nodes ?? []).slice(0, DETAIL_CHECKS).map(checkOf).filter((check): check is PrCheck => check !== null).sort(compareChecks);
  const comments = (pr.comments?.nodes ?? []).slice(-DETAIL_COMMENTS).flatMap((node) => {
    const comment = commentNode.safeParse(node);
    if (!comment.success) return [];
    const at = time(comment.data.updatedAt) ?? time(comment.data.createdAt);
    return at === null ? [] : [{ ...comment.data, at, author: comment.data.author.login.toLowerCase(), isBot: comment.data.author.__typename === "Bot", url: linkHref(comment.data.url) }];
  });
  const newestFirst = [...comments].sort((left, right) => right.at - left.at);
  const receipts: PrReceiptRead[] = newestFirst.flatMap((comment) => {
    const receipt = parseReceiptComment(comment.body);
    return receipt === null ? [] : [{ url: comment.url, author: comment.author, authorIsBot: comment.isBot, at: comment.at, ...receipt }];
  });
  const oldestFirst = [...comments].sort((left, right) => left.at - right.at);
  const screenshots: PrScreenshot[] = [
    ...screenshotsIn(pr.body ?? "").map((shot) => ({ ...shot, from: "description" as const, author: null, sourceUrl: null, at: null })),
    ...oldestFirst.flatMap((comment) => screenshotsIn(comment.body).map((shot) => ({ ...shot, from: "comment" as const, author: comment.author, sourceUrl: comment.url, at: comment.at }))),
  ];
  return {
    ok: true,
    read: {
      headSha: pr.headRefOid,
      checks,
      checksTotal: Math.max(contexts?.totalCount ?? 0, checks.length),
      receipts: receipts.slice(0, RECEIPTS_MAX),
      screenshots: screenshots.slice(0, SCREENSHOTS_MAX),
      commentsRead: comments.length,
      commentsTotal: Math.max(pr.comments?.totalCount ?? 0, comments.length),
    },
  };
}
