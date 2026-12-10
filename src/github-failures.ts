// Why a GitHub read failed, as Contributors may say it. Never gh's or
// GitHub's own words: those go to the plugin log only.
export type GithubFailure = "not_signed_in" | "rate_limited" | "timed_out" | "failed";
export const GITHUB_FAILURES: Record<GithubFailure, string> = {
  not_signed_in: "gh is not signed in to GitHub on the machine that reads it",
  rate_limited: "GitHub's rate limit is used up; Factory reads again in 10 minutes",
  timed_out: "gh did not answer in time",
  failed: "The GitHub read failed; the plugin log has the detail",
};
