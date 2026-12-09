// The GitHub read behind Contributors (NM-3477). The host worker runs `gh`
// with exactly these arguments, never through a shell; the background
// service parses the reply here. One read per repository and window: up to
// 100 pull requests and 100 issues updated since the window's first day, each
// with its author, state and, for a pull request, draft, review decision and
// the head commit's checks. Read-only: a GraphQL query, never a mutation.
import { z } from "zod";
import type { GithubIssue, GithubPr } from "./contract";

/** "owner/name", as GitHub allows them. */
export const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** Nodes per search; GitHub's own cap for one page. */
export const GITHUB_PAGE = 100;

export const GITHUB_QUERY = `query($prs: String!, $issues: String!) {
  viewer { login }
  prs: search(query: $prs, type: ISSUE, first: ${GITHUB_PAGE}) {
    issueCount
    nodes { ... on PullRequest { number title url state isDraft reviewDecision createdAt updatedAt author { login } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }
  }
  issues: search(query: $issues, type: ISSUE, first: ${GITHUB_PAGE}) {
    issueCount
    nodes { ... on Issue { number title url state createdAt updatedAt author { login } } }
  }
}`;

export function searchStrings(repo: string, since: string): { prs: string; issues: string } {
  return {
    prs: `repo:${repo} is:pr updated:>=${since} sort:updated-desc`,
    issues: `repo:${repo} is:issue updated:>=${since} sort:updated-desc`,
  };
}

/** The `gh` arguments for one repository's read. Refuses anything but a repository name and a day. */
export function githubArgs(repo: string, since: string): string[] {
  if (!REPO_PATTERN.test(repo)) throw new Error(`Not a GitHub repository: ${repo}`);
  if (!DAY_PATTERN.test(since)) throw new Error(`Not a day: ${since}`);
  const search = searchStrings(repo, since);
  return ["api", "graphql", "-f", `query=${GITHUB_QUERY}`, "-f", `prs=${search.prs}`, "-f", `issues=${search.issues}`];
}

/** The first day of a window of `days` ending at `now`, as GitHub's search reads it (UTC). */
export function windowStart(now: number, days: number): string {
  return new Date(now - days * 24 * 60 * 60_000).toISOString().slice(0, 10);
}

const author = z.object({ login: z.string() }).nullable().catch(null);
const prNode = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean().catch(false),
  reviewDecision: z.string().nullable().catch(null),
  createdAt: z.string(),
  updatedAt: z.string(),
  author,
  commits: z
    .object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable().catch(null) }) })).catch([]) })
    .nullable()
    .catch(null),
});
const issueNode = z.object({ number: z.number(), title: z.string(), url: z.string(), state: z.enum(["OPEN", "CLOSED"]), createdAt: z.string(), updatedAt: z.string(), author });
const replySchema = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
    prs: z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) }),
    issues: z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) }),
  }),
});

export type GithubRead = { ok: true; viewer: string; prs: Omit<GithubPr, "run" | "summary">[]; issues: GithubIssue[]; truncated: boolean } | { ok: false; reason: string };

const REVIEW: Record<string, GithubPr["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", REVIEW_REQUIRED: "review_required" };
function checksOf(state: string | null): GithubPr["checks"] {
  if (state === null) return "none";
  if (state === "SUCCESS") return "passing";
  if (state === "FAILURE" || state === "ERROR") return "failing";
  return "pending";
}

/** One repository's reply. Anything but the expected shape is a failed read with its reason. */
export function parseGithubSearch(repo: string, stdout: string): GithubRead {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: stdout.trim() === "" ? "gh printed nothing" : "gh printed something other than JSON" };
  }
  const errors = z.object({ errors: z.array(z.object({ message: z.string() })).min(1) }).safeParse(json);
  if (errors.success) return { ok: false, reason: errors.data.errors.map((error) => error.message).join("; ").slice(0, 300) };
  const reply = replySchema.safeParse(json);
  if (!reply.success) return { ok: false, reason: "GitHub's reply was not the expected shape" };
  const { viewer, prs, issues } = reply.data.data;
  const parsedPrs: Omit<GithubPr, "run" | "summary">[] = [];
  for (const node of prs.nodes) {
    const pr = prNode.safeParse(node);
    if (!pr.success || pr.data.author === null) continue;
    const { data } = pr;
    parsedPrs.push({
      repo,
      number: data.number,
      title: data.title,
      url: data.url,
      state: data.state === "MERGED" ? "merged" : data.state === "CLOSED" ? "closed" : data.isDraft ? "draft" : "open",
      review: REVIEW[data.reviewDecision ?? ""] ?? "none",
      checks: checksOf(data.commits?.nodes.at(-1)?.commit.statusCheckRollup?.state ?? null),
      author: data.author!.login.toLowerCase(),
      createdAt: Date.parse(data.createdAt),
      updatedAt: Date.parse(data.updatedAt),
    });
  }
  const parsedIssues: GithubIssue[] = [];
  for (const node of issues.nodes) {
    const issue = issueNode.safeParse(node);
    if (!issue.success || issue.data.author === null) continue;
    const { data } = issue;
    parsedIssues.push({
      repo,
      number: data.number,
      title: data.title,
      url: data.url,
      state: data.state === "OPEN" ? "open" : "closed",
      author: data.author!.login.toLowerCase(),
      createdAt: Date.parse(data.createdAt),
      updatedAt: Date.parse(data.updatedAt),
    });
  }
  return {
    ok: true,
    viewer: viewer.login.toLowerCase(),
    prs: parsedPrs,
    issues: parsedIssues,
    truncated: prs.issueCount > prs.nodes.length || issues.issueCount > issues.nodes.length,
  };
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
