// Per-person workload (FV-67, NM-3935): for each person the caller names
// (the Discord plugin passes its People records), their open runs on this BB,
// the runs waiting on them, and their open pull requests, each with when it
// last moved. It counts from the run list the Runs page shows and the pull
// requests the background GitHub read stored, so the two cannot disagree.
//
// A count is a number only when its source answered: an unread source makes
// it null and is named in `unavailable`, never read as zero. A collaborator's
// runs here are only the ones Discord intake started for them; one with none
// here works in their own BB, which this one cannot see, so their runs read
// as not visible, never as idle. No JSX here, so node:test runs it.
import type { GithubPr, RunSummary, WorkloadPerson, WorkloadPersonIn, WorkloadPr, WorkloadView } from "./contract";
import type { GithubFacts } from "./contributors";
import { isOpenPr } from "./contributors";
import type { RunStatus } from "./model";

export const OPEN_RUN_STATUSES: readonly RunStatus[] = ["running", "waiting", "blocked"];

/**
 * A run row the Runs page shows (a standing coordinator is not one) that you
 * started outside intake (NM-3933): by its own starter, or a work item by its
 * coordinator's, and not asked for through the Discord plugin. The Runs
 * page's Mine filter reads this.
 */
export function startedByYou(run: RunSummary, coordinators: ReadonlyMap<string, RunSummary>): boolean {
  const starter = (run.partOf === null ? undefined : coordinators.get(run.partOf.rootId)) ?? run;
  return !run.requestedBy && starter.starter.kind === "outside";
}

/** Who asked for a run from Discord is this person: by Discord id, or by GitHub login when the id was not recorded. */
function askedBy(run: RunSummary, person: WorkloadPersonIn): boolean {
  const asker = run.requestedBy;
  if (!asker) return false;
  if (asker.discordId) return asker.discordId === person.id;
  return asker.githubLogin !== null && person.githubLogin !== null && asker.githubLogin === person.githubLogin.toLowerCase();
}

export function buildWorkload(input: {
  now: number;
  people: readonly WorkloadPersonIn[];
  /** The Runs page's run list; null before the first index pass. */
  runs: readonly RunSummary[] | null;
  /** False when the Discord plugin could not say who asked for its runs. */
  requestersKnown: boolean;
  github: Pick<GithubFacts, "state" | "reason" | "prs" | "truncated">;
  /** Factory's owner logins: the owner setting, else gh's signed-in login. */
  ownerLogins: readonly string[];
  /** Sources the run list was built without, by the names `runs_list` gives them. */
  unavailable: readonly string[];
}): WorkloadView {
  const unavailable = [...input.unavailable];
  if (input.runs === null) unavailable.push("Run index (still loading)");
  if (!input.requestersKnown) unavailable.push("Who asked for Discord's runs");
  const githubOk = input.github.state === "ok";
  if (!githubOk) unavailable.push(input.github.state === "off" ? "GitHub (not set up)" : `GitHub${input.github.reason ? ` (${input.github.reason})` : ""}`);
  else for (const repo of input.github.truncated) unavailable.push(`GitHub pull requests past the first 100 in ${repo}`);

  const runsKnown = input.runs !== null && input.requestersKnown;
  // Rows of the Runs page: a standing coordinator is a row of its own only while live, and never counts as work.
  const rows = (input.runs ?? []).filter((run) => run.workItems === null);
  const coordinators = new Map((input.runs ?? []).filter((run) => run.workItems !== null).map((run) => [run.rootId, run]));
  const ownerLogins = new Set(input.ownerLogins.map((login) => login.toLowerCase()));

  const people = input.people.map((person): WorkloadPerson => {
    const theirs = rows.filter((run) => askedBy(run, person) || (person.owner && startedByYou(run, coordinators)));
    const open = theirs
      .filter((run) => OPEN_RUN_STATUSES.includes(run.status))
      .map((run) => ({ rootId: run.rootId, title: run.title, status: run.status, lastMovedAt: run.lastEventAt }))
      .sort((left, right) => right.lastMovedAt - left.lastMovedAt);
    const seen: WorkloadPerson["runs"]["seen"] = !runsKnown ? "unknown" : person.owner ? "all" : theirs.length > 0 ? "here" : "not-visible";
    const counted = seen === "all" || seen === "here";

    const logins = new Set(person.githubLogin === null ? [] : [person.githubLogin.toLowerCase()]);
    if (person.owner) for (const login of ownerLogins) logins.add(login);
    const why: WorkloadPerson["prs"]["why"] = !githubOk ? "unavailable" : logins.size === 0 ? "no-login" : null;
    const prs = why !== null ? [] : input.github.prs.filter((pr) => isOpenPr(pr) && logins.has(pr.author)).map(prItem).sort((left, right) => right.lastMovedAt - left.lastMovedAt);

    const times = [...(counted ? open : []), ...prs].map((item) => item.lastMovedAt);
    return {
      id: person.id,
      name: person.name,
      githubLogin: person.githubLogin,
      owner: person.owner,
      runs: {
        seen,
        open: counted ? open.length : null,
        waiting: counted ? open.filter((run) => run.status === "waiting").length : null,
        items: counted ? open : [],
      },
      prs: {
        draft: why === null ? prs.filter((pr) => pr.state === "draft").length : null,
        ready: why === null ? prs.filter((pr) => pr.state === "open").length : null,
        why,
        items: prs,
      },
      lastMovedAt: times.length === 0 ? null : Math.max(...times),
    };
  });
  return { now: input.now, people, unavailable };
}

function prItem(pr: Pick<GithubPr, "url" | "repo" | "number" | "title" | "state" | "updatedAt">): WorkloadPr {
  return { url: pr.url, repo: pr.repo, number: pr.number, title: pr.title, state: pr.state === "draft" ? "draft" : "open", lastMovedAt: pr.updatedAt };
}
