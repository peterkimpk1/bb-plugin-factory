// The Factory panel's routes, kept in the panel's sub-path: the Runs page
// (with its check-in filter, so `runs/needs-you` can be bookmarked), a run,
// Contributors, a person on it and one of their pull requests
// (`contributors/<person>/pr/<owner>/<name>/<number>`), the dashboard and
// Engineering, each with its project in the path.
import { isCheckIn, type CheckIn } from "../checkins";
import { REPO_PATTERN } from "../github";

/** The Runs page carries its check-in filter in the path, so `runs/needs-you` can be bookmarked. */
export type Route =
  | { page: "runs"; view: CheckIn }
  | { page: "run"; rootId: string; threadId: string | null }
  | { page: "contributors"; personId: string | null }
  | { page: "contributor-pr"; personId: string; repo: string; number: number }
  | { page: "dashboard"; projectId: string | null }
  | { page: "engineering"; projectId: string | null };

export function parseRoute(subPath: string): Route {
  const parts = subPath.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  if (parts[0] === "dashboard") return { page: "dashboard", projectId: parts[1] ?? null };
  if (parts[0] === "engineering") return { page: "engineering", projectId: parts[1] ?? null };
  if (parts[0] === "contributors" && parts[1] !== undefined && parts[2] === "pr" && parts.length === 6) {
    const repo = `${parts[3]}/${parts[4]}`.toLowerCase();
    if (REPO_PATTERN.test(repo) && /^[1-9]\d{0,8}$/.test(parts[5]!)) return { page: "contributor-pr", personId: parts[1], repo, number: Number(parts[5]) };
  }
  if (parts[0] === "contributors") return { page: "contributors", personId: parts[1] ?? null };
  if (parts[0] === "runs" && parts[1] !== undefined && /^thr_[a-z0-9]+$/.test(parts[1])) {
    const threadId = parts[2] !== undefined && /^thr_[a-z0-9]+$/.test(parts[2]) ? parts[2] : null;
    return { page: "run", rootId: parts[1], threadId };
  }
  if (parts[0] === "runs" && parts[1] !== undefined && isCheckIn(parts[1])) return { page: "runs", view: parts[1] };
  return { page: "runs", view: "all" };
}

export function routePath(route: Route): string {
  if (route.page === "dashboard" || route.page === "engineering") return route.projectId === null ? route.page : `${route.page}/${route.projectId}`;
  if (route.page === "contributor-pr") return `contributors/${encodeURIComponent(route.personId)}/pr/${route.repo}/${route.number}`;
  if (route.page === "contributors") return route.personId === null ? "contributors" : `contributors/${encodeURIComponent(route.personId)}`;
  if (route.page === "run") return route.threadId === null ? `runs/${route.rootId}` : `runs/${route.rootId}/${route.threadId}`;
  return route.view === "all" ? "" : `runs/${route.view}`;
}

/** The check-in filter last shown, so going back to Runs lands on it. Memory only; a reload starts at All. */
let lastView: CheckIn = "all";
export function rememberRunsView(view: CheckIn): void {
  lastView = view;
}
/** Runs, on the check-in filter last shown. */
export function runsRoute(): Route {
  return { page: "runs", view: lastView };
}
