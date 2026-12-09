// Contributors (NM-3477): one row per person, from what the background
// service read. A person is keyed by GitHub login. Their Discord requests join
// them only through the githubLogin the owner entered on the Discord plugin's
// People record, never through a display name; a Discord author without one
// gets a row of their own. The owner is left out: Discord's read already
// excludes them, and on GitHub the owner setting names them (gh's viewer only
// when it is empty). A source that did not answer reads as unavailable, never
// as empty. No JSX here, so node:test runs it.
import type { Contributor, ContributorSource, ContributorThread, ContributorsView, GithubIssue, GithubPr, RunSummary } from "./contract";
import { plural } from "./ui/format";

/** One thread as the Discord plugin's `contributors.threads` returns it (the shared contract, amendment 1). */
export type DiscordThreadIn = {
  threadId: string;
  guildId: string | null;
  channelId: string;
  authorId: string;
  authorName: string | null;
  githubLogin: string | null;
  request: string;
  state: ContributorThread["state"];
  openQuestion: string | null;
  runThreadId: string | null;
  taskKey: string | null;
  createdAt: number;
};

export type GithubFacts = ContributorSource & {
  repos: string[];
  windowDays: number;
  truncated: string[];
  /** gh's signed-in login, lowercased: the owner only when the owner setting is empty. */
  viewer: string | null;
  prs: Omit<GithubPr, "run" | "summary">[];
  issues: GithubIssue[];
};
export type DiscordFacts = ContributorSource & { threads?: DiscordThreadIn[] };
type RunRef = Pick<RunSummary, "rootId" | "title" | "status">;

/** An unlinked Discord author with no name: "Discord user" and the last four digits of their id. */
export function discordFallbackName(authorId: string): string {
  return `Discord user ${authorId.slice(-4)}`;
}

/** A pull request waiting on the owner, who alone merges: open, not sent back, checks green or none. */
export function readyForReview(pr: Pick<GithubPr, "state" | "review" | "checks">): boolean {
  return pr.state === "open" && pr.review !== "changes_requested" && (pr.checks === "passing" || pr.checks === "none");
}

export const isOpenPr = (pr: Pick<GithubPr, "state">) => pr.state === "open" || pr.state === "draft";
/** Discord's requests are readable: all of the read answered, or all but which runs it started. */
export const discordReadable = (source: Pick<ContributorSource, "state">) => source.state === "ok" || source.state === "partial";

export function buildContributors(input: {
  now: number;
  github: GithubFacts;
  discord: DiscordFacts;
  runs: readonly RunRef[];
  /** Every pull request a run on this BB made, by any of its threads, → that run's root (prRuns in src/view.ts). */
  runOfPr: ReadonlyMap<string, string>;
  /** Thread → its run's root, from the index. */
  rootOf: ReadonlyMap<string, string>;
  openPrLimit: number;
  owner: ContributorsView["owner"];
  readAt: number | null;
}): ContributorsView {
  const { github, discord, openPrLimit } = input;
  const runsById = new Map(input.runs.map((run) => [run.rootId, run]));
  const linked = (run: RunRef | undefined) => (run === undefined ? null : { rootId: run.rootId, title: run.title, status: run.status });
  const owners = new Set(input.owner.logins);
  const githubOk = github.state === "ok";
  const discordOk = discordReadable(discord);

  type Draft = { id: string; githubLogin: string | null; names: string[]; discord: Contributor["discord"]; threads: ContributorThread[]; prs: GithubPr[]; issues: GithubIssue[] };
  const people = new Map<string, Draft>();
  const person = (id: string, githubLogin: string | null): Draft => {
    let entry = people.get(id);
    if (entry === undefined) {
      entry = { id, githubLogin, names: [], discord: null, threads: [], prs: [], issues: [] };
      people.set(id, entry);
    }
    return entry;
  };

  if (discordOk) {
    for (const thread of [...(discord.threads ?? [])].sort((left, right) => right.createdAt - left.createdAt)) {
      const login = thread.githubLogin?.toLowerCase() ?? null;
      if (login !== null && owners.has(login)) continue;
      const entry = login === null ? person(`discord:${thread.authorId}`, null) : person(login, login);
      if (thread.authorName !== null && thread.authorName.trim() !== "") entry.names.push(thread.authorName.trim());
      entry.discord ??= { authorId: thread.authorId, linked: login !== null };
      const rootId = thread.runThreadId === null ? null : (input.rootOf.get(thread.runThreadId) ?? thread.runThreadId);
      entry.threads.push({
        threadId: thread.threadId,
        url: thread.guildId === null ? null : `https://discord.com/channels/${thread.guildId}/${thread.threadId}`,
        request: thread.request,
        state: thread.state,
        openQuestion: thread.openQuestion,
        taskKey: thread.taskKey,
        createdAt: thread.createdAt,
        run: rootId === null ? null : linked(runsById.get(rootId)),
      });
    }
  }
  if (githubOk) {
    for (const pr of github.prs) {
      if (owners.has(pr.author)) continue;
      const run = linked(runsById.get(input.runOfPr.get(pr.url) ?? ""));
      person(pr.author, pr.author).prs.push({ ...pr, run, summary: run === null ? "missing" : "run" });
    }
    for (const issue of github.issues) {
      if (owners.has(issue.author)) continue;
      person(issue.author, issue.author).issues.push(issue);
    }
  }

  const contributors: Contributor[] = [...people.values()].map((draft) => {
    const prs = [...draft.prs].sort((left, right) => right.updatedAt - left.updatedAt);
    const issues = [...draft.issues].sort((left, right) => right.updatedAt - left.updatedAt);
    const openPrs = draft.githubLogin === null || !githubOk ? null : prs.filter(isOpenPr).length;
    // Open counts are state, whatever the age; activity is what moved in the window.
    const times = [...draft.threads.map((thread) => thread.createdAt), ...prs.filter((pr) => pr.inWindow).map((pr) => pr.updatedAt), ...issues.filter((issue) => issue.inWindow).map((issue) => issue.updatedAt)];
    return {
      id: draft.id,
      name: draft.names[0] ?? draft.githubLogin ?? discordFallbackName(draft.discord?.authorId ?? draft.id),
      githubLogin: draft.githubLogin,
      discord: draft.discord,
      threads: draft.threads,
      prs,
      issues,
      openPrs,
      overLimit: openPrs !== null && openPrs > openPrLimit,
      needsYou: prs.filter(readyForReview).length,
      lastActiveAt: times.length === 0 ? null : Math.max(...times),
    };
  });
  contributors.sort((left, right) => Number(right.needsYou > 0) - Number(left.needsYou > 0) || (right.lastActiveAt ?? 0) - (left.lastActiveAt ?? 0) || left.name.localeCompare(right.name));
  const { viewer: _viewer, prs: _prs, issues: _issues, ...githubState } = github;
  const { threads: _threads, ...discordState } = discord;
  return { now: input.now, people: contributors, github: githubState, discord: discordState, openPrLimit, owner: input.owner, readAt: input.readAt };
}

/** A person's pull requests as the person page groups them: open (with drafts), merged, closed. */
export function groupPrs<T extends Pick<GithubPr, "state">>(prs: readonly T[]): { label: "Open" | "Merged" | "Closed"; prs: T[] }[] {
  return [
    { label: "Open", prs: prs.filter(isOpenPr) },
    { label: "Merged", prs: prs.filter((pr) => pr.state === "merged") },
    { label: "Closed", prs: prs.filter((pr) => pr.state === "closed") },
  ];
}

/** What a person's row says, what needs the owner first: "PR #207 waits on your review · 1 run working from Discord". */
export function personLine(person: Contributor, view: Pick<ContributorsView, "github" | "discord">): string {
  const parts: string[] = [];
  const ready = person.prs.filter(readyForReview);
  if (ready.length === 1) parts.push(`PR #${ready[0]!.number} waits on your review`);
  else if (ready.length > 1) parts.push(`${ready.length} PRs wait on your review`);
  const asked = person.threads.filter((thread) => thread.state === "asked").length;
  if (asked === 1) parts.push("Asked them a question in Discord");
  else if (asked > 1) parts.push(`Asked them ${asked} questions in Discord`);
  const working = person.threads.filter((thread) => thread.run?.status === "running").length;
  if (working > 0) parts.push(`${plural(working, "run")} working from Discord`);
  const failing = person.prs.filter((pr) => isOpenPr(pr) && pr.checks === "failing").length;
  if (failing > 0) parts.push(`${plural(failing, "PR")} failing checks`);
  if (person.githubLogin !== null) {
    if (view.github.state !== "ok") parts.push(view.github.state === "off" ? "GitHub not set up" : "GitHub unavailable");
    else if (person.prs.length === 0 && person.issues.length === 0) parts.push(`No GitHub activity in ${view.github.windowDays} days`);
  }
  return parts.length === 0 ? "Nothing open" : parts.join(" · ");
}
