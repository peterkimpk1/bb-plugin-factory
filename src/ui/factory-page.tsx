// The panel's frame: Runs, Contributors, Dashboard and Engineering tabs over the page the sub-path names.
// BB and the demo both render this, each with its own FactoryHost.
import { cn } from "@/lib/utils";
import { ContributorPrPage } from "./contributor-pr-page";
import { ContributorsPage, PersonPage } from "./contributors-page";
import { DashboardPage } from "./dashboard-page";
import { EngineeringPage } from "./engineering-page";
import { parseRoute, runsRoute, useHost, type Route } from "./host";
import { RunPage } from "./run-page";
import { RunsPage } from "./runs-page";

export function FactoryPage({ subPath }: { subPath: string }) {
  const host = useHost();
  const route = parseRoute(subPath);
  const section =
    route.page === "dashboard" || route.page === "engineering" ? route.page : route.page === "contributors" || route.page === "contributor-pr" ? "contributors" : "runs";
  // Dashboard and Engineering keep the project picked on either.
  const projectId = route.page === "dashboard" || route.page === "engineering" ? route.projectId : null;
  const links: { value: typeof section; label: string; to: Route }[] = [
    { value: "runs", label: "Runs", to: route.page === "runs" ? route : runsRoute() },
    { value: "contributors", label: "Contributors", to: { page: "contributors", personId: null } },
    { value: "dashboard", label: "Dashboard", to: { page: "dashboard", projectId } },
    { value: "engineering", label: "Engineering", to: { page: "engineering", projectId } },
  ];
  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <nav className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-4 [scrollbar-width:none]" aria-label="Factory">
        <span className="mr-3 text-sm font-medium">Factory</span>
        {links.map((link) => (
          <button
            key={link.value}
            type="button"
            aria-current={section === link.value ? "page" : undefined}
            onClick={() => host.go(link.to)}
            className={cn(
              "h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-md px-2.5 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              section === link.value ? "bg-state-active text-foreground" : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
            )}
          >
            {link.label}
          </button>
        ))}
        <span className="ml-auto hidden whitespace-nowrap text-xs text-muted-foreground lg:inline">Reads everything; sends only what you type in a message box</span>
      </nav>
      {route.page === "run" ? (
        <div className="min-h-0 flex-1">
          <RunPage key={route.rootId} rootId={route.rootId} threadId={route.threadId} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-4 py-4">
            {route.page === "dashboard" ? (
              <DashboardPage projectId={route.projectId} />
            ) : route.page === "engineering" ? (
              <EngineeringPage projectId={route.projectId} />
            ) : route.page === "contributor-pr" ? (
              <ContributorPrPage key={`${route.personId}/${route.repo}/${route.number}`} personId={route.personId} repo={route.repo} number={route.number} />
            ) : route.page === "contributors" ? (
              route.personId === null ? <ContributorsPage /> : <PersonPage key={route.personId} personId={route.personId} />
            ) : (
              <RunsPage view={route.page === "runs" ? route.view : "all"} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
