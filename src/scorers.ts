// The metrics document's scorers section: three numbers about how well runs
// land, each a pure function over facts a script reads. scripts/scorers.mjs
// prints them; the dashboard only renders what it printed.
//
// A unit is whatever the facts group by: a pull request ("pr:3851") or a run
// root ("thr_..."). Times are ISO strings or epoch milliseconds.

type When = string | number;
const ms = (value: When | null | undefined): number => (typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN);
const ratio = (part: number, whole: number): number | null => (whole > 0 ? Number((part / whole).toFixed(4)) : null);

/** Median and nearest-rank p75, as FV-7's cycle times compute them. */
export function distribution(samples: readonly number[]): { median: number | null; p75: number | null; n: number } {
  const sorted = samples.filter(Number.isFinite).sort((left, right) => left - right);
  const n = sorted.length;
  if (n === 0) return { median: null, p75: null, n: 0 };
  return { median: (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2, p75: sorted[Math.ceil(0.75 * n) - 1] ?? null, n };
}

function byUnit<T extends { unit: string }>(rows: readonly T[]): Map<string, T[]> {
  const units = new Map<string, T[]>();
  for (const row of rows) units.set(row.unit, [...(units.get(row.unit) ?? []), row]);
  return units;
}

// ---------- first-pass verification ----------

/** One verification command, as the verification receipts record it. */
export type VerificationAttempt = { unit: string; requirement: string; status: string; startedAt: When; superseded?: boolean };
export type FirstPassVerification = { passedFirstPass: number; total: number; rate: number | null };

/**
 * Of the units with at least one finished verification, the share whose every
 * requirement passed before it ever failed. Superseded and unfinished runs do
 * not count; a failure after a requirement's first pass is not a miss.
 */
export function firstPassVerification(attempts: readonly VerificationAttempt[]): FirstPassVerification {
  const finished = attempts.filter((row) => row.superseded !== true && (row.status === "passed" || row.status === "failed"));
  let passedFirstPass = 0;
  let total = 0;
  for (const rows of byUnit(finished).values()) {
    total += 1;
    const first = new Map<string, string>();
    for (const row of [...rows].sort((left, right) => ms(left.startedAt) - ms(right.startedAt))) {
      if (!first.has(row.requirement)) first.set(row.requirement, row.status);
    }
    if ([...first.values()].every((status) => status === "passed")) passedFirstPass += 1;
  }
  return { passedFirstPass, total, rate: ratio(passedFirstPass, total) };
}

// ---------- review rounds ----------

/** One review verdict on a unit. */
export type ReviewVerdict = { unit: string; at: When; verdict: string };
export type ReviewRounds = { median: number | null; p75: number | null; n: number };

const ACCEPTED = new Set(["accepted", "approved", "accept", "approve", "pass", "passed"]);

/**
 * Rounds of review until the first accepting verdict, over the units that
 * were accepted (and, given `units`, only those). Verdicts after acceptance
 * add no round.
 */
export function reviewRounds(reviews: readonly ReviewVerdict[], units?: readonly string[]): ReviewRounds {
  const only = units === undefined ? null : new Set(units);
  const samples: number[] = [];
  for (const [unit, rows] of byUnit(reviews)) {
    if (only !== null && !only.has(unit)) continue;
    const ordered = [...rows].sort((left, right) => ms(left.at) - ms(right.at));
    const accepted = ordered.findIndex((row) => ACCEPTED.has(row.verdict.trim().toLowerCase()));
    if (accepted !== -1) samples.push(accepted + 1);
  }
  return distribution(samples);
}

// ---------- reverted pull requests ----------

export type PullRequestFacts = { number: number; title: string; mergedAt: string | null; mergeCommitSha?: string | null; body?: string | null };
export type CommitFacts = { sha: string; message: string; at?: string | null };
export type RevertedRef = { number: number; title: string; revertedBy: string };
export type RevertedPullRequests = { reverted: number; merged: number; rate: number | null; refs: RevertedRef[] };

const REVERT_TITLE = /^Revert "(.+)"$/;
const REVERTS_NUMBER = /\bReverts?\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/gi;
const REVERTS_COMMIT = /\bThis reverts commit ([0-9a-f]{7,40})\b/gi;

/** What a revert names: pull request numbers, commit hashes and the reverted title. */
function revertTargets(title: string, text: string): { numbers: Set<number>; shas: string[]; title: string | null } {
  return {
    numbers: new Set([...text.matchAll(REVERTS_NUMBER)].map((match) => Number(match[1]))),
    shas: [...text.matchAll(REVERTS_COMMIT)].map((match) => match[1]!.toLowerCase()),
    title: REVERT_TITLE.exec(title.trim())?.[1] ?? null,
  };
}

/**
 * Pull requests merged in the window that a merged pull request or a commit
 * later reverted. A revert names its target the way GitHub writes one:
 * "Reverts owner/repo#123" or "Reverts #123", or "This reverts commit <sha>"
 * for the merge commit. Only a revert that names neither falls back to its
 * title, `Revert "<title>"`, and then reverts just the latest pull request
 * with that title merged before it.
 */
export function revertedPullRequests(input: { pullRequests: readonly PullRequestFacts[]; commits?: readonly CommitFacts[]; since: When; until: When }): RevertedPullRequests {
  const since = ms(input.since);
  const until = ms(input.until);
  const merged = input.pullRequests.filter((pr) => Number.isFinite(ms(pr.mergedAt)));
  const inWindow = merged.filter((pr) => ms(pr.mergedAt) >= since && ms(pr.mergedAt) < until);
  const reverters = [
    ...merged.map((pr) => ({ ref: `#${pr.number}`, self: pr.number as number | null, at: ms(pr.mergedAt), ...revertTargets(pr.title, `${pr.title}\n${pr.body ?? ""}`) })),
    ...(input.commits ?? []).map((commit) => {
      const [subject = ""] = commit.message.split("\n");
      return { ref: commit.sha.slice(0, 7), self: null as number | null, at: ms(commit.at), ...revertTargets(subject, commit.message) };
    }),
  ].sort((left, right) => (Number.isFinite(left.at) ? left.at : Infinity) - (Number.isFinite(right.at) ? right.at : Infinity));

  /** What each revert reverted: the pull requests it names, else the one its title points at. */
  const revertedBy = new Map<number, string>();
  const mark = (number: number, ref: string) => {
    if (!revertedBy.has(number)) revertedBy.set(number, ref);
  };
  for (const revert of reverters) {
    const named = merged.filter(
      (pr) =>
        pr.number !== revert.self &&
        (revert.numbers.has(pr.number) || (pr.mergeCommitSha != null && revert.shas.some((target) => pr.mergeCommitSha!.toLowerCase().startsWith(target)))),
    );
    if (revert.numbers.size > 0 || revert.shas.length > 0) {
      for (const pr of named) mark(pr.number, revert.ref);
      continue;
    }
    if (revert.title === null) continue;
    const latest = merged
      .filter((pr) => pr.number !== revert.self && pr.title === revert.title && !(ms(pr.mergedAt) > revert.at))
      .sort((left, right) => ms(right.mergedAt) - ms(left.mergedAt) || right.number - left.number)[0];
    if (latest !== undefined) mark(latest.number, revert.ref);
  }
  const refs = [...inWindow]
    .sort((left, right) => left.number - right.number)
    .flatMap((pr) => (revertedBy.has(pr.number) ? [{ number: pr.number, title: pr.title, revertedBy: revertedBy.get(pr.number)! }] : []));
  return { reverted: refs.length, merged: inWindow.length, rate: ratio(refs.length, inWindow.length), refs };
}

// ---------- the section ----------

/** The metrics document's `scorers` section. */
export type Scorers = { firstPassVerification: FirstPassVerification; reviewRounds: ReviewRounds; revertedPullRequests: RevertedPullRequests };

/** What scripts/scorers.mjs reads. Each list may be left out; its scorer is then empty. */
export type ScorersInput = {
  window: { since: When; until: When };
  verification?: VerificationAttempt[];
  reviews?: ReviewVerdict[];
  /** When given, review rounds count only these units, such as the merged pull requests. */
  mergedUnits?: string[];
  pullRequests?: PullRequestFacts[];
  commits?: CommitFacts[];
};

export const SCORERS = {
  "first-pass-verification": "firstPassVerification",
  "review-rounds": "reviewRounds",
  "reverted-prs": "revertedPullRequests",
} as const satisfies Record<string, keyof Scorers>;
export type ScorerName = keyof typeof SCORERS;

export function scorersReport(input: ScorersInput): Scorers {
  if (input === null || typeof input !== "object" || typeof input.window !== "object" || input.window === null) throw new Error("The input has no window.");
  if (!Number.isFinite(ms(input.window.since)) || !Number.isFinite(ms(input.window.until))) throw new Error("The window's since and until must be times.");
  return {
    firstPassVerification: firstPassVerification(input.verification ?? []),
    reviewRounds: reviewRounds(input.reviews ?? [], input.mergedUnits),
    revertedPullRequests: revertedPullRequests({ pullRequests: input.pullRequests ?? [], commits: input.commits ?? [], since: input.window.since, until: input.window.until }),
  };
}

// ---------- from the run index (NM-3873) ----------

/** What the Dashboard knows of one run for the scorers: the run index's summary and its receipts. */
export type ScoredRun = {
  rootId: string;
  projectId: string;
  title: string;
  outcome: string | null;
  /** When the run ended; for a merge, when GitHub says it merged. */
  endedAt: number | null;
  /** Agents that worked in the Review column, one per round. */
  reviewRounds: number;
  pr: { number: number; title: string } | null;
  /** Set on a standing coordinator, whose work items are runs of their own. */
  workItems: number | null;
  verification: readonly { requirement: string; status: string; startedAt: number; superseded: boolean }[];
};

/**
 * The scorers over one project's runs in a window, from what the run index
 * holds. A unit is a run. First-pass verification reads each run's receipts
 * started in the window. Review rounds are the Review agents of each run that
 * merged in the window, counting only reviewed runs. Reverts are among the
 * pull requests runs merged, by number or title as GitHub writes a revert.
 * A standing coordinator is left out: its work items are runs of their own.
 */
export function scorersFromRuns(runs: readonly ScoredRun[], window: { projectId: string; since: number; until: number }): Scorers {
  const inside = (at: number | null): at is number => at !== null && at >= window.since && at < window.until;
  const own = runs.filter((run) => run.projectId === window.projectId && run.workItems === null);
  const attempts = own.flatMap((run) =>
    run.verification.filter((row) => inside(row.startedAt)).map((row) => ({ unit: run.rootId, requirement: row.requirement, status: row.status, startedAt: row.startedAt, superseded: row.superseded })),
  );
  const merged = own.filter((run) => run.outcome === "merged" && run.pr !== null && run.endedAt !== null);
  const rounds = merged.filter((run) => inside(run.endedAt) && run.reviewRounds > 0).map((run) => run.reviewRounds);
  const { median, p75, n } = distribution(rounds);
  return {
    firstPassVerification: firstPassVerification(attempts),
    reviewRounds: { median, p75, n },
    revertedPullRequests: revertedPullRequests({
      pullRequests: merged.map((run) => ({ number: run.pr!.number, title: run.pr!.title, mergedAt: new Date(run.endedAt!).toISOString(), body: null })),
      since: window.since,
      until: window.until,
    }),
  };
}
