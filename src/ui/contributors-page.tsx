// Contributors (NM-3477): one row per person, keyed by GitHub login, with
// their Discord requests (Claudia's reply threads), issues and pull requests.
// Discord joins a person only through the githubLogin the owner entered on
// the Discord plugin's People page; a Discord author without one has a row of
// their own, badged. A source that did not answer says so: a count it would
// give reads "Unavailable", never 0. A person's page leads with what needs
// you, then Discord requests, pull requests (open, merged, closed) and issues.
// A pull request no run on this BB made opens its page in Factory
// (contributor-pr-page.tsx), with GitHub one click away beside it.
import { useMemo, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { RUN_STATUS_LABELS } from "../model";
import type { Contributor, ContributorThread, ContributorsView, GithubIssue, GithubPr } from "../contract";
import { discordReadable, groupPrs, isOpenPr, personLine, readyForReview } from "../contributors";
import { chipClass } from "./checkin-bar";
import { ago, dateTime, initials, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { Icon, type IconName } from "./icon";
import { isPlainClick, pullRequestHref } from "./links";
import { EmptyState, NoticeBadge, SourceBanner, Spinner, StatusGlyph } from "./parts";

type Filter = "everyone" | "needs-you" | "open-prs" | "not-linked";
const FILTERS: { value: Filter; label: string; github: boolean }[] = [
  { value: "everyone", label: "Everyone", github: false },
  { value: "needs-you", label: "Needs you", github: true },
  { value: "open-prs", label: "Open PRs", github: true },
  { value: "not-linked", label: "Not linked", github: false },
];
const matches: Record<Filter, (person: Contributor) => boolean> = {
  everyone: () => true,
  "needs-you": (person) => person.needsYou > 0,
  "open-prs": (person) => (person.openPrs ?? 0) > 0,
  "not-linked": (person) => person.githubLogin === null || person.discord === null,
};

/** The list's filter and search, kept while the panel stays open. Memory only. */
const kept = { filter: "everyone" as Filter, query: "" };

const COLUMNS = "grid-cols-[24px_minmax(0,1fr)] md:grid-cols-[24px_minmax(0,1fr)_72px_72px_80px_96px]";

export function ContributorsPage() {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad("contributors_list", () => host.contributorsList());
  const [filter, setFilterState] = useState<Filter>(kept.filter);
  const [query, setQueryState] = useState(kept.query);
  const setFilter = (next: Filter) => setFilterState((kept.filter = next));
  const setQuery = (next: string) => setQueryState((kept.query = next));
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (data?.people ?? []).filter(matches[filter]).filter((person) => needle === "" || [person.name, person.githubLogin ?? "", person.id].some((text) => text.toLowerCase().includes(needle)));
  }, [data, filter, query]);

  if (data === undefined) {
    return loading ? <Spinner label="Reading contributors" /> : <EmptyState icon="CloudOff" title="Contributors could not be read">{error}</EmptyState>;
  }
  const githubOk = data.github.state === "ok";
  return (
    <div className="space-y-3">
      <SourceBanners view={data} />
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Filter contributors" className="flex flex-wrap items-center gap-2">
          {FILTERS.map((entry) => {
            const count = data.people.filter(matches[entry.value]).length;
            const known = githubOk || !entry.github;
            return (
              <button
                key={entry.value}
                type="button"
                aria-pressed={filter === entry.value}
                title={known ? undefined : "GitHub unavailable"}
                onClick={() => setFilter(entry.value)}
                className={chipClass(filter === entry.value, entry.value === "needs-you" && known && count > 0)}
              >
                {entry.label}
                <span className="font-mono text-xs tabular-nums opacity-70">{known ? count : "–"}</span>
              </button>
            );
          })}
        </div>
        <div className="relative ml-auto w-full sm:w-60">
          <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search people or handles" aria-label="Search contributors" className="h-8 pl-8 text-base sm:text-sm" />
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon="Users" title={data.people.length === 0 ? "No contributors yet" : "No contributors match"}>
          {data.people.length === 0 ? emptyReason(data) : "Change the filter or the search."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          <li aria-hidden className={cn("hidden items-center gap-x-3 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground md:grid", COLUMNS)}>
            <span />
            <span>Person</span>
            <span className="text-right">Discord</span>
            <span className="text-right">Issues</span>
            <span className="text-right">Open PRs</span>
            <span className="text-right">Last active</span>
          </li>
          {shown.map((person) => (
            <PersonRow key={person.id} person={person} view={data} now={now} onOpen={() => host.go({ page: "contributors", personId: person.id })} />
          ))}
        </ul>
      )}
      <SourcesFooter view={data} now={now} count={shown.length} />
    </div>
  );
}

/** Why the list is empty: only when every source answered is it really empty. */
function emptyReason(view: ContributorsView): string {
  if (view.github.state !== "ok" || !discordReadable(view.discord)) return "Contributors fill in when GitHub and the Discord plugin answer.";
  return `Nobody else opened an issue or pull request, or sent a Discord request, in the last ${view.github.windowDays} days.`;
}

function SourceBanners({ view }: { view: ContributorsView }) {
  return (
    <>
      {view.github.state === "ok" ? null : (
        <SourceBanner>
          {view.github.state === "off" ? "GitHub is not set up" : "GitHub is not answering"}
          {view.github.reason === null ? "" : `: ${view.github.reason}`}. Issue and pull request counts show as unavailable, and people known only from GitHub appear when it answers.
        </SourceBanner>
      )}
      {view.discord.state === "ok" ? null : view.discord.state === "partial" ? (
        <SourceBanner>Discord requests show, but only part of the Discord read answered: {view.discord.reason}. Runs it started say their requester is unknown.</SourceBanner>
      ) : (
        <SourceBanner>
          Discord requests are unavailable{view.discord.reason === null ? "" : `: ${view.discord.reason}`}. People known only from Discord appear when the Discord plugin answers.
        </SourceBanner>
      )}
      {view.github.truncated.length === 0 ? null : (
        <SourceBanner>GitHub returned its first 100 results for {view.github.truncated.join(", ")}; older activity there is left out.</SourceBanner>
      )}
    </>
  );
}

function SourcesFooter({ view, now, count }: { view: ContributorsView; now: number; count?: number }) {
  const read = (source: ContributorsView["github"] | ContributorsView["discord"]) =>
    source.state === "ok" ? `read ${source.readAt === null ? "" : ago(source.readAt, now)}` : source.state === "partial" ? "partly read" : source.state === "off" ? "not set up" : "unavailable";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {count === undefined ? null : <span>{plural(count, "person", "people")}</span>}
      <span className="inline-flex items-center gap-1.5">
        <Icon name="MessageSquare" className="size-3.5" aria-hidden />
        Discord: Claudia's reply threads, last {view.github.windowDays} days, {read(view.discord)}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Icon name="GitPullRequest" className="size-3.5" aria-hidden />
        GitHub: {view.github.repos.length === 0 ? "no repositories" : view.github.repos.join(", ")}, last {view.github.windowDays} days, {read(view.github)}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Icon name="User" className="size-3.5" aria-hidden />
        {view.owner.from === "setting"
          ? `Leaving out your work: ${view.owner.logins.map((login) => `@${login}`).join(", ")}`
          : view.owner.from === "gh"
            ? `Leaving out @${view.owner.logins[0]}, the account gh is signed in as. Set Your GitHub logins in the plugin settings if that is not you`
            : "Your GitHub login is unknown: set Your GitHub logins in the plugin settings"}
      </span>
    </div>
  );
}

/** The badges a person carries: an unlinked identity, and more open pull requests than the limit. */
function PersonBadges({ person, view }: { person: Contributor; view: ContributorsView }) {
  return (
    <>
      {person.githubLogin === null ? (
        <NoticeBadge icon="Unlink" label="Not linked to GitHub" warn>
          <p className="text-sm font-medium text-foreground">Discord only</p>
          <p>Discord user id {person.discord?.authorId} has no GitHub login on their People record in the Discord plugin.</p>
          <p>Factory never matches a person by name. Add their GitHub login on the Discord plugin's People page and this row joins their GitHub work.</p>
        </NoticeBadge>
      ) : null}
      {person.githubLogin !== null && person.discord === null && discordReadable(view.discord) ? (
        <NoticeBadge icon="MessageSquare" label="No Discord mapping">
          <p className="text-sm font-medium text-foreground">GitHub only</p>
          <p>No People record in the Discord plugin names {person.githubLogin}, so their Discord requests, if any, are not shown here.</p>
        </NoticeBadge>
      ) : null}
      {person.overLimit ? (
        <NoticeBadge icon="TriangleAlert" label={`${person.openPrs} open PRs`} warn>
          <p className="text-sm font-medium text-foreground">Over your limit of {view.openPrLimit}</p>
          <p>
            {person.name} has {plural(person.openPrs ?? 0, "open pull request")} across {plural(view.github.repos.length, "repository", "repositories")}. Factory only shows this; nothing blocks
            them. Change the limit in the plugin settings.
          </p>
        </NoticeBadge>
      ) : null}
    </>
  );
}

function Count({ value, known }: { value: number | null; known: boolean }) {
  if (!known) return <span className="block text-right text-xs text-muted-foreground">Unavailable</span>;
  if (value === null) return <span className="block text-right text-xs text-muted-foreground">–</span>;
  return <span className="block text-right font-mono text-xs tabular-nums">{value}</span>;
}

function PersonRow({ person, view, now, onOpen }: { person: Contributor; view: ContributorsView; now: number; onOpen: () => void }) {
  const githubOk = view.github.state === "ok";
  const discordOk = discordReadable(view.discord);
  const openIssues = person.issues.filter((issue) => issue.state === "open").length;
  const phone = [
    person.discord === null ? null : discordOk ? plural(person.threads.length, "request") : "Discord unavailable",
    person.githubLogin === null || !githubOk ? null : `${plural(openIssues, "open issue")} · ${plural(person.openPrs ?? 0, "open PR")}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className={cn("relative grid items-center gap-x-3 px-3 py-2.5 hover:bg-state-hover has-[button:focus-visible]:bg-state-hover", COLUMNS)}>
      <Tile name={person.name} />
      <span className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <button type="button" onClick={onOpen} className="min-w-0 cursor-pointer truncate text-left text-sm font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none">
            {person.name}
          </button>
          <span className="truncate font-mono text-xs text-muted-foreground">{person.githubLogin === null ? "Discord" : `@${person.githubLogin}`}</span>
          <PersonBadges person={person} view={view} />
        </span>
        <span className={cn("block truncate text-xs", person.needsYou > 0 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{personLine(person, view)}</span>
        {phone === "" ? null : <span className="block truncate text-xs text-muted-foreground md:hidden">{phone}</span>}
      </span>
      <span className="hidden md:block">{person.discord === null ? <Count value={null} known /> : <Count value={person.threads.length} known={discordOk} />}</span>
      <span className="hidden md:block">{person.githubLogin === null ? <Count value={null} known /> : <Count value={openIssues} known={githubOk} />}</span>
      <span className="hidden md:block">{person.githubLogin === null ? <Count value={null} known /> : <Count value={person.openPrs} known={githubOk} />}</span>
      <span className="hidden text-right text-xs text-muted-foreground md:block">{person.lastActiveAt === null ? "–" : ago(person.lastActiveAt, now)}</span>
    </li>
  );
}

export function Tile({ name, large = false }: { name: string; large?: boolean }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center rounded-full border border-border bg-muted font-medium text-muted-foreground", large ? "size-9 text-sm" : "size-6 text-xs")} aria-hidden>
      {initials(name)}
    </span>
  );
}

// ---------- a person's page ----------

export function PersonPage({ personId }: { personId: string }) {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad("contributors_list", () => host.contributorsList());
  if (data === undefined) {
    return loading ? <Spinner label="Reading contributors" /> : <EmptyState icon="CloudOff" title="Contributors could not be read">{error}</EmptyState>;
  }
  const person = data.people.find((entry) => entry.id === personId);
  const back = (
    <nav className="flex items-center gap-1 text-xs text-muted-foreground" aria-label="Breadcrumb">
      <button type="button" className="cursor-pointer hover:text-foreground hover:underline" onClick={() => host.go({ page: "contributors", personId: null })}>
        Contributors
      </button>
      <Icon name="ChevronRight" className="size-3" aria-hidden />
      <span className="truncate">{person?.name ?? personId}</span>
    </nav>
  );
  if (person === undefined) {
    return (
      <div className="space-y-3">
        {back}
        <SourceBanners view={data} />
        <EmptyState icon="SearchX" title="Not on Contributors now">
          Nothing from them in the last {data.github.windowDays} days, or the source that lists them is not answering.
        </EmptyState>
      </div>
    );
  }
  const githubOk = data.github.state === "ok";
  const discordOk = discordReadable(data.discord);
  const ready = person.prs.filter(readyForReview);
  const open = (url: string) => host.openUrl(url);
  const openRun = (rootId: string) => host.go({ page: "run", rootId, threadId: null });
  const openDetail = (pr: GithubPr) => host.go({ page: "contributor-pr", personId: person.id, repo: pr.repo, number: pr.number });
  const identity = [
    person.githubLogin === null ? "No GitHub login" : `@${person.githubLogin} on GitHub`,
    person.discord === null ? (discordOk ? "no Discord mapping" : "Discord unavailable") : person.discord.linked ? "Discord linked in People" : "Discord, not linked",
  ].join(" · ");

  const discordSection =
    person.githubLogin !== null && person.discord === null && discordOk ? (
      <SectionEmpty icon="MessageSquare" title="No Discord mapping">
        No People record in the Discord plugin names @{person.githubLogin}. Their Discord requests, if any, are not shown.
      </SectionEmpty>
    ) : !discordOk ? (
      <SectionEmpty icon="CloudOff" title="Discord unavailable">
        {data.discord.reason ?? "The Discord plugin is not answering"}. This is not the same as having none.
      </SectionEmpty>
    ) : person.threads.length === 0 ? (
      <SectionEmpty icon="MessageSquare" title="No Discord requests">None in the last {data.github.windowDays} days.</SectionEmpty>
    ) : (
      <List>{person.threads.map((thread) => <ThreadRow key={thread.threadId} thread={thread} now={now} onOpen={open} onRun={openRun} />)}</List>
    );
  const githubEmpty = (what: string): ReactNode =>
    person.githubLogin === null ? (
      <SectionEmpty icon="Unlink" title="Not linked to GitHub">Add their GitHub login on the Discord plugin's People page. Factory never guesses one from a name.</SectionEmpty>
    ) : !githubOk ? (
      <SectionEmpty icon="CloudOff" title="GitHub unavailable">{data.github.reason ?? "gh did not answer"}. This is not the same as having none.</SectionEmpty>
    ) : (
      <SectionEmpty icon={what === "pull requests" ? "GitPullRequest" : "CircleDot"} title={`No ${what}`}>
        None by @{person.githubLogin} in {data.github.repos.join(", ")} in the last {data.github.windowDays} days.
      </SectionEmpty>
    );
  // An open one counts whatever its age; the window bounds activity.
  const olderOpenPrs = person.prs.filter((pr) => !pr.inWindow && isOpenPr(pr));
  const prSection =
    person.prs.length === 0 ? (
      githubEmpty("pull requests")
    ) : (
      <List>
        {groupPrs(person.prs.filter((pr) => pr.inWindow)).map((group) => (
          <Group key={group.label} label={group.label} count={group.prs.length} none={`None ${group.label.toLowerCase()}`}>
            {group.prs.map((pr) => <PrRow key={pr.url} pr={pr} now={now} onOpen={open} onRun={openRun} onDetail={openDetail} />)}
          </Group>
        ))}
        {olderOpenPrs.length === 0 ? null : (
          <Group label={`Open, last updated before the ${data.github.windowDays} days`} count={olderOpenPrs.length}>
            {olderOpenPrs.map((pr) => <PrRow key={pr.url} pr={pr} now={now} onOpen={open} onRun={openRun} onDetail={openDetail} />)}
          </Group>
        )}
      </List>
    );
  const openIssues = person.issues.filter((issue) => issue.state === "open" && issue.inWindow);
  const closedIssues = person.issues.filter((issue) => issue.state === "closed" && issue.inWindow);
  const olderOpenIssues = person.issues.filter((issue) => issue.state === "open" && !issue.inWindow);
  const issueSection =
    person.issues.length === 0 ? (
      githubEmpty("issues")
    ) : (
      <List>
        {[["Open", openIssues], ["Closed", closedIssues], [`Open, last updated before the ${data.github.windowDays} days`, olderOpenIssues]].map(([label, list]) =>
          list.length === 0 ? null : (
            <Group key={label as string} label={label as string} count={list.length}>
              {(list as GithubIssue[]).map((issue) => <IssueRow key={issue.url} issue={issue} now={now} onOpen={open} />)}
            </Group>
          ),
        )}
      </List>
    );

  return (
    <div className="space-y-4">
      {back}
      <SourceBanners view={data} />
      <header className="flex flex-wrap items-start gap-3">
        <Tile name={person.name} large />
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="flex min-w-0 flex-wrap items-center gap-2 text-lg font-medium">
            <span className="truncate">{person.name}</span>
            <PersonBadges person={person} view={data} />
          </h1>
          <p className="text-xs text-muted-foreground">{identity}</p>
          <p className={cn("text-xs", person.needsYou > 0 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{personLine(person, data)}</p>
        </div>
        {person.githubLogin === null ? null : (
          <button
            type="button"
            onClick={() => open(`https://github.com/${person.githubLogin}`)}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="ExternalLink" className="size-4" aria-hidden />
            GitHub profile
          </button>
        )}
      </header>
      {ready.length === 0 ? null : (
        <Section title="Needs you" count={ready.length} note="Only you merge">
          <List>{ready.map((pr) => <PrRow key={pr.url} pr={pr} now={now} onOpen={open} onRun={openRun} onDetail={openDetail} />)}</List>
        </Section>
      )}
      <Section title="Discord requests" count={discordOk && person.discord !== null ? person.threads.length : null} note="Claudia's reply threads">
        {discordSection}
      </Section>
      <Section title="Pull requests" count={githubOk && person.githubLogin !== null ? person.prs.length : null}>
        {prSection}
      </Section>
      <Section title="Issues" count={githubOk && person.githubLogin !== null ? person.issues.length : null}>
        {issueSection}
      </Section>
      <SourcesFooter view={data} now={now} />
    </div>
  );
}

export function Section({ title, count, note, children }: { title: string; count: number | null; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h2 className="flex items-baseline gap-2 text-sm font-medium">
        {title}
        {count === null ? null : <span className="font-mono text-xs text-muted-foreground">{count}</span>}
        {note === undefined ? null : <span className="text-xs font-normal text-muted-foreground">{note}</span>}
      </h2>
      {children}
    </section>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">{children}</ul>;
}

function Group({ label, count, none, children }: { label: string; count: number; none?: string; children: ReactNode }) {
  return (
    <>
      <li className="flex gap-1.5 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        {label} <span className="font-mono">{count}</span>
      </li>
      {count === 0 && none !== undefined ? <li className="px-3 py-2 pl-10 text-xs text-muted-foreground">{none}</li> : children}
    </>
  );
}

export function SectionEmpty({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 rounded-lg border border-border px-6 py-6 text-center">
      <Icon name={icon} className="size-5 text-muted-foreground" aria-hidden />
      <div className="text-sm font-medium">{title}</div>
      <div className="max-w-md text-xs text-muted-foreground">{children}</div>
    </div>
  );
}

/** One item: its glyph in the shared icon column, a linked title, one muted line, and its run on this BB when there is one. */
function ItemRow({
  icon,
  title,
  url,
  line,
  attention = false,
  badge,
  run,
  onOpen,
  onRun,
  onTitle,
}: {
  icon: ReactNode;
  title: string;
  url: string | null;
  line: string;
  attention?: boolean;
  badge?: ReactNode;
  run: GithubPr["run"];
  onOpen: (url: string) => void;
  onRun?: (rootId: string) => void;
  /** Where the title leads inside Factory; the item's URL then shows as its own GitHub link. */
  onTitle?: () => void;
}) {
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-x-3 px-3 py-2.5">
      <span className="mt-0.5">{icon}</span>
      <span className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {onTitle !== undefined ? (
            <>
              <button type="button" onClick={onTitle} className="min-w-0 cursor-pointer truncate text-left text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                {title}
              </button>
              {url === null ? null : <GithubLink url={url} onOpen={onOpen} />}
            </>
          ) : url === null ? (
            <span className="min-w-0 truncate text-sm font-medium">{title}</span>
          ) : (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                event.preventDefault();
                onOpen(url);
              }}
              className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {title}
            </a>
          )}
          {badge}
        </span>
        <span className={cn("block truncate text-xs", attention ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{line}</span>
        {run === null || onRun === undefined ? null : (
          <button type="button" onClick={() => onRun(run.rootId)} className="mt-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            <StatusGlyph status={run.status} className="size-3" />
            <span className="truncate">
              Run on this BB: {run.title} · {RUN_STATUS_LABELS[run.status].toLowerCase()}
            </span>
          </button>
        )}
      </span>
    </li>
  );
}

export const PR_GLYPH: Record<GithubPr["state"], { icon: IconName; className: string; label: string }> = {
  open: { icon: "GitPullRequest", className: "text-emerald-600 dark:text-emerald-400", label: "Open" },
  draft: { icon: "GitPullRequestDraft", className: "text-muted-foreground", label: "Draft" },
  merged: { icon: "GitMerge", className: "text-violet-700 dark:text-violet-300", label: "Merged" },
  closed: { icon: "GitPullRequestClosed", className: "text-muted-foreground", label: "Closed" },
};
export const CHECKS: Record<GithubPr["checks"], string> = { passing: "checks passing", failing: "checks failing", pending: "checks running", none: "no checks" };
export const REVIEW: Record<GithubPr["review"], string | null> = { approved: "approved", changes_requested: "changes requested", review_required: null, none: null };
export const repoName = (repo: string) => repo.split("/")[1] ?? repo;

function PrRow({ pr, now, onOpen, onRun, onDetail }: { pr: GithubPr; now: number; onOpen: (url: string) => void; onRun: (rootId: string) => void; onDetail: (pr: GithubPr) => void }) {
  const glyph = PR_GLYPH[pr.state];
  const ready = readyForReview(pr);
  const line = [
    `#${pr.number}`,
    repoName(pr.repo),
    ready ? "Ready for your review" : glyph.label,
    isOpenPr(pr) ? CHECKS[pr.checks] : null,
    isOpenPr(pr) ? REVIEW[pr.review] : null,
    `updated ${ago(pr.updatedAt, now)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <ItemRow
      icon={<Icon name={glyph.icon} className={cn("size-4", glyph.className)} aria-label={glyph.label} />}
      title={pr.title}
      url={pr.url}
      line={line}
      attention={ready}
      run={pr.run}
      onOpen={onOpen}
      onRun={onRun}
      // A run on this BB has its own page; GitHub-only work opens its detail here.
      onTitle={pr.run === null ? () => onDetail(pr) : undefined}
      badge={
        // Only where it bears on a review: an open pull request no run here made.
        pr.summary === "missing" && pr.state === "open" ? (
          <NoticeBadge icon="TriangleAlert" label="Summary missing" warn>
            <p className="text-sm font-medium text-foreground">No run summary for #{pr.number}</p>
            <p>No run on this BB made this pull request, and its author's BB publishes no run summary yet, so Factory cannot show how it was built or reviewed.</p>
          </NoticeBadge>
        ) : null
      }
    />
  );
}

/** A small "GitHub" link beside a title that leads inside Factory. Only an https github.com URL becomes one. */
export function GithubLink({ url, onOpen, label = "GitHub" }: { url: string; onOpen: (url: string) => void; label?: string }) {
  const href = pullRequestHref(url);
  if (href === null) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen(href);
      }}
      className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Icon name="ExternalLink" className="size-3" aria-hidden />
      {label}
    </a>
  );
}

function IssueRow({ issue, now, onOpen }: { issue: GithubIssue; now: number; onOpen: (url: string) => void }) {
  const open = issue.state === "open";
  return (
    <ItemRow
      icon={<Icon name={open ? "CircleDot" : "CircleCheck"} className={cn("size-4", open ? "text-emerald-600 dark:text-emerald-400" : "text-violet-700 dark:text-violet-300")} aria-label={open ? "Open issue" : "Closed issue"} />}
      title={issue.title}
      url={issue.url}
      line={`#${issue.number} · ${repoName(issue.repo)} · ${open ? "Open" : "Closed"} · updated ${ago(issue.updatedAt, now)}`}
      run={null}
      onOpen={onOpen}
    />
  );
}

const THREAD_STATE: Record<ContributorThread["state"], { label: string; className: string }> = {
  started: { label: "Started a run", className: "text-sky-600 dark:text-sky-400" },
  asked: { label: "Asked which kind of work", className: "text-amber-600 dark:text-amber-400" },
  replied: { label: "Replied with a route", className: "text-emerald-600 dark:text-emerald-400" },
  refused: { label: "Refused", className: "text-destructive" },
  failed: { label: "Could not be handled", className: "text-destructive" },
  open: { label: "Not settled yet", className: "text-muted-foreground" },
};

function ThreadRow({ thread, now, onOpen, onRun }: { thread: ContributorThread; now: number; onOpen: (url: string) => void; onRun: (rootId: string) => void }) {
  const state = THREAD_STATE[thread.state];
  const what = thread.state === "asked" && thread.openQuestion !== null ? `${state.label}: ${thread.openQuestion} · waiting on them` : state.label;
  return (
    <ItemRow
      icon={<Icon name="MessageSquare" className={cn("size-4", state.className)} aria-label={state.label} />}
      title={`“${thread.request}”`}
      url={thread.url}
      line={[what, thread.taskKey, `${ago(thread.createdAt, now)}`, thread.url === null ? "no link: server unknown" : null].filter(Boolean).join(" · ")}
      run={thread.run}
      onOpen={onOpen}
      onRun={onRun}
      badge={<span className="sr-only">{dateTime(thread.createdAt)}</span>}
    />
  );
}
