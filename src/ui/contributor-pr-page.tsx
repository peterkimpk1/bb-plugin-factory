// One contributor's pull request, in Factory (NM-3732): the work no run on this
// BB made, traced to head-specific evidence. It shows the head commit's SHA,
// its hosted checks with their links, the verification receipts published on
// the pull request and its screenshots, all from what the background GitHub
// read stored; the page never calls GitHub. It keeps two things apart: the
// contributor's own receipt, which is information they produced on their
// machine, and your qualification, which your merge queue makes from GitHub
// at the exact head and which reuses nothing from theirs.
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { ContributorPrView, PrCheck, PrDetail, PrReceipt, PrScreenshot } from "../contract";
import { isOpenPr, readyForReview } from "../contributors";
import { checkSummary, contributorReceipt, ownerQualification, shortSha, DETAIL_COMMENTS } from "../pr-detail";
import { CHECKS, GithubLink, List, PR_GLYPH, REVIEW, Section, SectionEmpty, repoName } from "./contributors-page";
import { ago, dateTime, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { Icon, type IconName } from "./icon";
import { isPlainClick, pullRequestHref } from "./links";
import { EmptyState, SourceBanner, Spinner } from "./parts";

export function ContributorPrPage({ personId, repo, number }: { personId: string; repo: string; number: number }) {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad(`contributor_pr:${personId}:${repo}:${number}`, () => host.contributorPr({ personId, repo, number }));
  const back = (
    <nav className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground" aria-label="Breadcrumb">
      <button type="button" className="shrink-0 cursor-pointer hover:text-foreground hover:underline" onClick={() => host.go({ page: "contributors", personId: null })}>
        Contributors
      </button>
      <Icon name="ChevronRight" className="size-3 shrink-0" aria-hidden />
      <button type="button" className="min-w-0 cursor-pointer truncate hover:text-foreground hover:underline" onClick={() => host.go({ page: "contributors", personId })}>
        {data?.person?.name ?? personId}
      </button>
      <Icon name="ChevronRight" className="size-3 shrink-0" aria-hidden />
      <span className="shrink-0">
        {repoName(repo)} #{number}
      </span>
    </nav>
  );
  if (data === undefined) {
    return loading ? <Spinner label="Reading the pull request" /> : <EmptyState icon="CloudOff" title="The pull request could not be read">{error}</EmptyState>;
  }
  const githubBanner =
    data.github.state === "ok" ? null : (
      <SourceBanner>
        {data.github.state === "off" ? "GitHub is not set up" : "GitHub is not answering"}
        {data.github.reason === null ? "" : `: ${data.github.reason}`}. What shows here is from the last good read.
      </SourceBanner>
    );
  const { pr } = data;
  if (pr === null) {
    return (
      <div className="space-y-3">
        {back}
        {githubBanner}
        <EmptyState icon="SearchX" title="Not on Contributors now">
          {repo} #{number} is not among {data.person?.name ?? personId}'s pull requests in the last GitHub read.
        </EmptyState>
      </div>
    );
  }
  const glyph = PR_GLYPH[pr.state];
  const open = (url: string) => host.openUrl(url);
  const line = [
    `${pr.repo} #${pr.number}`,
    readyForReview(pr) ? "Ready for your review" : glyph.label,
    isOpenPr(pr) ? CHECKS[pr.checks] : null,
    isOpenPr(pr) ? REVIEW[pr.review] : null,
    `by @${pr.author}`,
    `opened ${ago(pr.createdAt, now)}`,
    pr.endedAt === null ? `updated ${ago(pr.updatedAt, now)}` : `${pr.state === "merged" ? "merged" : "closed"} ${ago(pr.endedAt, now)}`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-4">
      {back}
      {githubBanner}
      <header className="flex flex-wrap items-start gap-3">
        <span className="mt-1 inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-muted">
          <Icon name={glyph.icon} className={cn("size-4", glyph.className)} aria-label={glyph.label} />
        </span>
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-lg font-medium [overflow-wrap:anywhere]">{pr.title}</h1>
          <p className="text-xs text-muted-foreground">{line}</p>
          {pr.run === null ? (
            <p className="mt-1 text-xs text-muted-foreground">No run on this BB made this pull request. Everything below is what GitHub showed Factory's background read.</p>
          ) : (
            <button type="button" onClick={() => host.go({ page: "run", rootId: pr.run!.rootId, threadId: null })} className="mt-1 cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              Run on this BB: {pr.run.title}
            </button>
          )}
        </div>
        <ExternalButton url={pr.url} onOpen={open} label="Open on GitHub" />
      </header>
      {data.detailNote === null ? null : <SourceBanner>{data.detailNote}</SourceBanner>}
      <HeadCommit sha={pr.headSha ?? data.detail?.headSha ?? null} checkedSha={data.detail?.headSha ?? null} />
      {data.detail === null ? (
        <SectionEmpty icon="Clock" title="No checks, receipts or screenshots read">
          {data.detailNote ?? "Factory has not read this pull request's detail."}
        </SectionEmpty>
      ) : (
        <Detail view={data} detail={data.detail} now={now} onOpen={open} />
      )}
      <p className="text-xs text-muted-foreground">
        {data.detail === null ? "" : `Read from GitHub ${ago(data.detail.readAt, now)} by Factory's background pass. `}This page never calls GitHub.
      </p>
    </div>
  );
}

function Detail({ view, detail, now, onOpen }: { view: ContributorPrView; detail: PrDetail; now: number; onOpen: (url: string) => void }) {
  const author = view.pr!.author;
  return (
    <>
      <Section title="Receipts" count={detail.receipts.length} note="Theirs is information; yours is the qualification">
        <div className="grid gap-3 md:grid-cols-2">
          <ContributorCard detail={detail} author={author} now={now} onOpen={onOpen} />
          <OwnerCard detail={detail} now={now} onOpen={onOpen} />
        </div>
      </Section>
      <Section title="Hosted checks" count={detail.checksTotal} note={checkSummary(detail.checks)}>
        {detail.checks.length === 0 ? (
          <SectionEmpty icon="CircleMinus" title="No hosted checks">GitHub reported none for this head commit.</SectionEmpty>
        ) : (
          <List>
            {detail.checks.map((check, index) => <CheckRow key={`${check.kind}:${check.name}:${index}`} check={check} now={now} onOpen={onOpen} />)}
            {detail.checksTotal > detail.checks.length ? <li className="px-3 py-2 pl-10 text-xs text-muted-foreground">{plural(detail.checksTotal - detail.checks.length, "more check")} on GitHub</li> : null}
          </List>
        )}
      </Section>
      <Section title="Screenshots" count={detail.screenshots.length} note="From the description and the latest comments">
        {detail.screenshots.length === 0 ? (
          <SectionEmpty icon="Image" title="No screenshots attached">
            None in the description or the last {Math.min(detail.commentsTotal, DETAIL_COMMENTS)} comments.
          </SectionEmpty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {detail.screenshots.map((shot) => <Screenshot key={shot.url} shot={shot} now={now} onOpen={onOpen} />)}
          </ul>
        )}
      </Section>
      {detail.receipts.length === 0 ? null : (
        <Section title="Every receipt comment" count={detail.receipts.length} note={`In the last ${plural(detail.commentsRead, "comment")}`}>
          <List>{detail.receipts.map((receipt, index) => <ReceiptRow key={`${receipt.url ?? ""}:${index}`} receipt={receipt} now={now} onOpen={onOpen} />)}</List>
        </Section>
      )}
    </>
  );
}

function HeadCommit({ sha, checkedSha }: { sha: string | null; checkedSha: string | null }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (sha === null) return;
    navigator.clipboard?.writeText(sha).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <Section title="Head commit" count={null}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-3 py-2.5">
        <Icon name="GitCommitHorizontal" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {sha === null ? (
          <span className="text-sm text-muted-foreground">GitHub gave no head SHA</span>
        ) : (
          <>
            <span className="font-mono text-sm font-medium">{shortSha(sha)}</span>
            <code className="min-w-0 select-all break-all font-mono text-xs text-muted-foreground">{sha}</code>
            <button type="button" onClick={copy} className="ml-auto inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
              <Icon name={copied ? "Check" : "Copy"} className="size-3.5" aria-hidden />
              {copied ? "Copied" : "Copy"}
            </button>
          </>
        )}
      </div>
      {sha !== null && checkedSha !== null && sha !== checkedSha ? <p className="text-xs text-amber-700 dark:text-amber-300">Checks below are for {shortSha(checkedSha)}, read before the latest push.</p> : null}
    </Section>
  );
}

// ---------- receipts ----------

function Card({ tone, icon, kicker, badge, title, children, foot }: { tone: "muted" | "good" | "warn"; icon: IconName; kicker: string; badge: string; title: string; children?: ReactNode; foot: string }) {
  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border px-3 py-3", tone === "good" ? "border-emerald-600/40 bg-emerald-500/5" : tone === "warn" ? "border-amber-600/40 bg-amber-500/5" : "border-border")}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon name={icon} className={cn("size-4", tone === "good" ? "text-emerald-600 dark:text-emerald-400" : tone === "warn" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} aria-hidden />
        <span className="text-sm font-medium">{kicker}</span>
        <span className={cn("rounded-full border px-2 py-0.5 text-[11px] leading-none", tone === "good" ? "border-emerald-600/40 text-emerald-700 dark:text-emerald-300" : "border-border text-muted-foreground")}>{badge}</span>
      </div>
      <div className={cn("text-sm", tone === "warn" ? "text-amber-700 dark:text-amber-300" : undefined)}>{title}</div>
      {children}
      <p className="mt-auto text-xs text-muted-foreground">{foot}</p>
    </div>
  );
}

function ReceiptFacts({ receipt, now, onOpen }: { receipt: PrReceipt; now: number; onOpen: (url: string) => void }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
      <dt className="text-muted-foreground">Status</dt>
      <dd className="font-medium">{receipt.status ?? "unreadable"}</dd>
      <dt className="text-muted-foreground">Verified head</dt>
      <dd className="font-mono">{shortSha(receipt.headSha) ?? "unreadable"}</dd>
      <dt className="text-muted-foreground">Receipt</dt>
      <dd className="truncate font-mono" title={receipt.receiptSha256 ?? undefined}>
        {receipt.receiptSha256 === null ? "unreadable" : `${receipt.receiptSha256.slice(0, 12)}…`}
      </dd>
      <dt className="text-muted-foreground">Posted</dt>
      <dd>
        <span title={dateTime(receipt.at)}>
          by @{receipt.author}
          {receipt.authorIsBot ? " (app)" : ""} {ago(receipt.at, now)}
        </span>
        {receipt.url === null ? null : (
          <>
            {" · "}
            <GithubLink url={receipt.url} onOpen={onOpen} label="Comment" />
          </>
        )}
      </dd>
    </dl>
  );
}

const CONTRIBUTOR_FOOT = "Made on the contributor's own machine. It shows what they ran. It is not your qualification.";

function ContributorCard({ detail, author, now, onOpen }: { detail: PrDetail; author: string; now: number; onOpen: (url: string) => void }) {
  const { state, receipt } = contributorReceipt(detail);
  const kicker = "Contributor's receipt";
  const badge = "Information only";
  if (state === "missing") {
    return (
      <Card tone="muted" icon="User" kicker={kicker} badge={badge} title="None published" foot={CONTRIBUTOR_FOOT}>
        <p className="text-xs text-muted-foreground">No receipt comment from @{author} in the last {plural(detail.commentsRead, "comment")}.</p>
      </Card>
    );
  }
  if (state === "unreadable") {
    return (
      <Card tone="warn" icon="TriangleAlert" kicker={kicker} badge={badge} title="Could not be read" foot={CONTRIBUTOR_FOOT}>
        <p className="text-xs text-muted-foreground">A receipt comment is here, but its status, head or digest is not in the expected form.</p>
        {receipt?.url == null ? null : <GithubLink url={receipt.url} onOpen={onOpen} label="Open the comment" />}
      </Card>
    );
  }
  const title = state === "current" ? `${receipt!.status === "satisfied" ? "Satisfied" : `Status ${receipt!.status}`} at this head` : "Only for another commit, not this head";
  return (
    <Card tone={state === "stale" ? "warn" : "muted"} icon="User" kicker={kicker} badge={badge} title={title} foot={CONTRIBUTOR_FOOT}>
      <ReceiptFacts receipt={receipt!} now={now} onOpen={onOpen} />
    </Card>
  );
}

const OWNER_FOOT = "Your merge queue re-verifies the exact head from GitHub. It reuses nothing from the contributor's receipt.";

function OwnerCard({ detail, now, onOpen }: { detail: PrDetail; now: number; onOpen: (url: string) => void }) {
  const { state, receipt } = ownerQualification(detail);
  const kicker = "Your qualification";
  const badge = "Owner";
  if (state === "none") {
    return (
      <Card tone="muted" icon="ShieldCheck" kicker={kicker} badge={badge} title="Not qualified at this head" foot={OWNER_FOOT}>
        <p className="text-xs text-muted-foreground">No receipt from your GitHub logins on this pull request.</p>
      </Card>
    );
  }
  const title = state === "qualified" ? "Qualified at this head" : state === "not_satisfied" ? `Your receipt at this head is ${receipt!.status}` : "Only for another commit, not this head";
  return (
    <Card tone={state === "qualified" ? "good" : "warn"} icon="ShieldCheck" kicker={kicker} badge={badge} title={title} foot={OWNER_FOOT}>
      <ReceiptFacts receipt={receipt!} now={now} onOpen={onOpen} />
    </Card>
  );
}

const SOURCE_LABEL: Record<PrReceipt["source"], string> = { contributor: "Contributor", owner: "You", other: "Someone else" };
const HEAD_LABEL: Record<PrReceipt["head"], string> = { current: "this head", stale: "another commit", unknown: "head unknown" };

function ReceiptRow({ receipt, now, onOpen }: { receipt: PrReceipt; now: number; onOpen: (url: string) => void }) {
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-x-3 px-3 py-2.5">
      <Icon name={receipt.source === "owner" ? "ShieldCheck" : receipt.readable ? "User" : "TriangleAlert"} className={cn("mt-0.5 size-4", receipt.readable ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400")} aria-hidden />
      <span className="min-w-0 text-xs">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium">{SOURCE_LABEL[receipt.source]}</span>
          <span className="font-mono text-muted-foreground">@{receipt.author}</span>
          {receipt.url === null ? null : <GithubLink url={receipt.url} onOpen={onOpen} label="Comment" />}
        </span>
        <span className="block text-muted-foreground">
          {receipt.readable ? `${receipt.status} · ${shortSha(receipt.headSha)} (${HEAD_LABEL[receipt.head]})` : "Unreadable receipt"} · {ago(receipt.at, now)}
        </span>
      </span>
    </li>
  );
}

// ---------- checks and screenshots ----------

const OUTCOME: Record<PrCheck["outcome"], { icon: IconName; className: string; label: string }> = {
  failing: { icon: "CircleX", className: "text-destructive", label: "Failing" },
  pending: { icon: "Clock", className: "text-amber-600 dark:text-amber-400", label: "Running" },
  passing: { icon: "CircleCheck", className: "text-emerald-600 dark:text-emerald-400", label: "Passing" },
  neutral: { icon: "CircleMinus", className: "text-muted-foreground", label: "Neutral" },
  skipped: { icon: "CircleMinus", className: "text-muted-foreground", label: "Skipped" },
};

function CheckRow({ check, now, onOpen }: { check: PrCheck; now: number; onOpen: (url: string) => void }) {
  const outcome = OUTCOME[check.outcome];
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-3 px-3 py-2">
      <Icon name={outcome.icon} className={cn("mt-0.5 size-4", outcome.className)} aria-label={outcome.label} />
      <span className="min-w-0">
        <span className="block truncate text-sm">{check.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[check.state, check.kind === "status" ? "commit status" : "check run", check.at === null ? null : ago(check.at, now)].filter(Boolean).join(" · ")}
        </span>
      </span>
      {check.url === null ? <span className="text-xs text-muted-foreground">No link</span> : <ExternalLink url={check.url} onOpen={onOpen} label={`Details on ${hostOf(check.url)}`} />}
    </li>
  );
}

function Screenshot({ shot, now, onOpen }: { shot: PrScreenshot; now: number; onOpen: (url: string) => void }) {
  const [failed, setFailed] = useState(false);
  const caption = shot.alt === "" ? "Screenshot" : shot.alt;
  const source = shot.from === "description" ? "From the description" : `From @${shot.author}'s comment${shot.at === null ? "" : `, ${ago(shot.at, now)}`}`;
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border">
      <a
        href={shot.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          event.preventDefault();
          onOpen(shot.url);
        }}
        className="block aspect-video bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {failed ? (
          <span className="flex h-full flex-col items-center justify-center gap-1 px-3 text-center text-xs text-muted-foreground">
            <Icon name="Image" className="size-5" aria-hidden />
            Preview unavailable here. Open it on GitHub.
          </span>
        ) : (
          <img src={shot.url} alt={caption} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-full w-full object-contain" />
        )}
      </a>
      <div className="min-w-0 space-y-0.5 px-3 py-2 text-xs">
        <div className="truncate font-medium" title={caption}>
          {caption}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
          <span>{source}</span>
          {shot.sourceUrl === null ? null : <GithubLink url={shot.sourceUrl} onOpen={onOpen} label="Comment" />}
        </div>
      </div>
    </li>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "the web";
  }
};

/** A link to any https URL the read kept (a check's details page), opened the BB way on a plain click. */
function ExternalLink({ url, onOpen, label }: { url: string; onOpen: (url: string) => void; label: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen(url);
      }}
      title={label}
      className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Icon name="ExternalLink" className="size-3" aria-hidden />
      Details
    </a>
  );
}

/** The pull request's own page on GitHub; nothing when its URL is not an https github.com one. */
function ExternalButton({ url, onOpen, label }: { url: string; onOpen: (url: string) => void; label: string }) {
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
      className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Icon name="ExternalLink" className="size-4" aria-hidden />
      {label}
    </a>
  );
}
