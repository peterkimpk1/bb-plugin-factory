// Engineering (FV-11, NM-3448): renders the factory score report the
// project's engineering command prints (`factory:score -- --json`, FV-9):
// each rule's state and trend with its evidence, the open proposals, and
// shipped proposals before and after, those that did not move their score
// first. It computes nothing: every value, state and reason is the report's.
// Refresh runs the command; nothing here spawns, posts or merges.
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import sampleDocument from "../fixtures/engineering-v1.json";
import type { CommandState, EngineeringView } from "../contract";
import {
  ENGINEERING_COMMAND_EXAMPLE,
  parseEngineering,
  splitProposals,
  type ChangeClass,
  type EngineeringReport as Report,
  type EvidenceRow,
  type EvidenceValue,
  type Proposal,
  type ProposalStatus,
  type Scorer,
  type ScorerStatus,
} from "../engineering";
import { LineChart, SeriesTable, type Series } from "./charts";
import { CommandBar, listOf, PALETTE, SampleBanner, shownState, Stat, useRefresh, ViewToggle, windowOf, type View } from "./dashboard-parts";
import { compactDuration, dateTime, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { Icon, type IconName } from "./icon";
import { EmptyState, Spinner } from "./parts";

type Tone = "critical" | "warn" | "good" | "info" | "muted";
const TONES: Record<Tone, string> = {
  critical: "border-destructive/40 bg-destructive/10 text-destructive",
  warn: "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  good: "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  info: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  muted: "border-border text-muted-foreground",
};
type State = { label: string; tone: Tone; icon: IconName };
const SCORER_STATE: Record<ScorerStatus, State> = {
  fired: { label: "Fired", tone: "warn", icon: "CircleDot" },
  quiet: { label: "Quiet", tone: "good", icon: "CircleCheck" },
  unavailable: { label: "Unavailable", tone: "muted", icon: "CloudOff" },
};
const PROPOSAL_STATE: Record<ProposalStatus, State> = {
  open: { label: "Open", tone: "info", icon: "GitPullRequestDraft" },
  moved: { label: "Moved score", tone: "good", icon: "CircleCheck" },
  pending_recheck: { label: "Waiting for re-check", tone: "muted", icon: "Clock" },
  failed_recheck: { label: "Failed re-check", tone: "critical", icon: "TriangleAlert" },
};
const CHANGE_CLASS: Record<ChangeClass, { label: string; title: string }> = {
  fix: { label: "Fix (PR)", title: "Ships as a normal pull request through the usual gates." },
  rule_change: { label: "Rule change (owner approval)", title: "Edits rule source, a skill, routing or AGENTS.md, and needs the owner's approval." },
};
/** Shipped proposals that need someone first: a failed re-check, then one still waiting. */
const SHIPPED_ORDER: Record<ProposalStatus, number> = { failed_recheck: 0, pending_recheck: 1, moved: 2, open: 3 };
const INPUT_LABELS: Record<string, string> = {
  verifyFailures: "verify:failures",
  factoryMetrics: "metrics:factory",
  findingLedgers: "review finding ledgers",
  reviewReads: "review reads",
  git: "git history",
  proposals: "the proposal ledger",
};
const KIND_LABELS: Record<string, string> = { test: "Tests", "finding-class": "Finding classes", "pull-request": "Pull requests", ratchet: "Ratchets" };

/** The contract's example report, shown (and labelled) until a project has an engineering command. */
const SAMPLE = parseEngineering(JSON.stringify(sampleDocument));

export function EngineeringPage({ projectId }: { projectId: string | null }) {
  const host = useHost();
  const now = useNow();
  const { data, error, loading, reload } = useLoad(`engineering_get:${projectId}`, () => host.engineeringGet(projectId));
  const [view, setView] = useState<View>("charts");
  const [hostId, setHostId] = useState<string | null>(null);
  const refresh = useRefresh(host.engineeringRefresh, reload);

  if (data === undefined) {
    return loading ? <Spinner label="Reading Engineering" /> : <EmptyState icon="CloudOff" title="Engineering could not be read">{error}</EmptyState>;
  }
  const state = shownState(data, hostId);
  return (
    <div className={cn("space-y-4", PALETTE)}>
      <CommandBar
        view={data}
        state={state}
        now={now}
        unset="No engineering command set"
        busy={refresh.refreshing || data.refreshing}
        error={refresh.error}
        onProject={(next) => host.go({ page: "engineering", projectId: next })}
        onHost={setHostId}
        onRefresh={() => void refresh.run(data.projectId)}
      />
      <div className="flex items-end justify-between gap-3">
        <p className="text-sm text-muted-foreground">The rules factory:score scores, and the proposals made to move them.</p>
        <ViewToggle view={view} onChange={setView} />
      </div>
      <EngineeringBody data={data} state={state} view={view} />
    </div>
  );
}

/** The report on screen: the sample until the project has an engineering command. */
function EngineeringBody({ data, state, view }: { data: EngineeringView; state: CommandState | null; view: View }) {
  const parsed = useMemo(() => (state?.output == null ? null : parseEngineering(state.output)), [state?.output]);
  const project = data.projects.find((entry) => entry.id === data.projectId);
  if (data.command === null) {
    return (
      <div className="space-y-4">
        <SampleBanner title={`Sample data, not ${project?.name ?? "this project"}`}>
          These rules and proposals are the factory score contract&apos;s example report. Live scores replace them once the project has an engineering command (FV-9&apos;s factory:score). Set it under Settings, Factory, Project commands, for example{" "}
          <code className="break-all font-mono text-xs">{`{"project": "${data.projectId ?? "proj_…"}", "engineering": "${ENGINEERING_COMMAND_EXAMPLE}"}`}</code>.
        </SampleBanner>
        {SAMPLE.ok ? <EngineeringReport report={SAMPLE.report} view={view} error={null} command={null} /> : null}
      </div>
    );
  }
  if (parsed === null && data.refreshing) return <Spinner label="Running the engineering command" />;
  if (parsed === null || !parsed.ok) {
    const why =
      parsed !== null && !parsed.ok
        ? parsed.error
        : (state?.error ?? (data.hosts.length === 0 ? "No machine holds a checkout of this project, so the command has nowhere to run." : "Press Refresh to run it now."));
    return (
      <EmptyState icon="TriangleAlert" title={state?.ranAt == null ? "The engineering command has not run yet" : "No factory score to show"}>
        <span className="block">{why}</span>
        <code className="mt-2 block break-all font-mono text-xs">{data.command}</code>
      </EmptyState>
    );
  }
  return <EngineeringReport report={parsed.report} view={view} error={state?.error ?? null} command={data.command} />;
}

/** One factory score report. `command` is null for the sample. */
export function EngineeringReport({ report, view, error, command }: { report: Report; view: View; error: string | null; command: string | null }) {
  const { open, shipped } = splitProposals(report.proposals);
  const byRule = new Map(report.scorers.map((entry) => [entry.id, entry]));
  const failed = shipped.filter((entry) => entry.status === "failed_recheck");
  const unread = Object.entries(report.coverage.inputs)
    .filter(([, status]) => status === "unavailable")
    .map(([name]) => INPUT_LABELS[name] ?? name);
  const ledger = report.coverage.inputs.proposals ?? "complete";
  const span = report.window === null ? "" : windowOf([report.window.since.slice(0, 10), report.window.until.slice(0, 10)]);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        {error === null ? null : (
          <p className="flex items-center gap-2 text-xs text-destructive">
            <Icon name="TriangleAlert" className="size-3.5 shrink-0" aria-hidden />
            The last run failed ({error}). Showing the last good result.
          </p>
        )}
        {unread.length === 0 && report.coverage.notes.length === 0 ? null : (
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Icon name="CloudOff" className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              {unread.length === 0 ? null : <>Not read: {listOf(unread)}. </>}
              {report.coverage.notes.join(" ")}
            </span>
          </p>
        )}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Stat label="Rules fired" value={report.firedCount === null ? "–" : `${report.firedCount} of ${report.scorers.length}`} note={span} />
          <Stat label="Proposals open" value={String(open.length)} note="Not shipped yet" />
          <Stat label="Failed re-checks" value={String(failed.length)} note={failed.length === 0 ? "Nothing to revert or close out" : "Revert or close out"} />
        </div>
      </div>

      <section className="space-y-3">
        <SectionHeading title="Scorers" count={report.scorers.length}>
          Each rule, its state now and its trend{span === "" ? "" : ` over ${span}`}
        </SectionHeading>
        {report.scorers.length === 0 ? <p className="text-sm text-muted-foreground">The report scored no rules.</p> : null}
        {report.scorers.map((scorer) => (
          <ScorerCard key={scorer.id} scorer={scorer} view={view} />
        ))}
      </section>

      {ledger !== "complete" && report.proposals.length === 0 ? (
        <section className="space-y-3">
          <SectionHeading title="Proposals" />
          <p className="text-sm text-muted-foreground">
            {ledger === "not-requested"
              ? "factory:score ran without a proposal ledger, so no proposals were re-scored. Pass --proposals <file> to add them."
              : "factory:score could not read its proposal ledger, so no proposals were re-scored. The note above says why."}
          </p>
        </section>
      ) : (
        <>
          <section className="space-y-3">
            <SectionHeading title="Open proposals" count={open.length}>
              Not shipped yet, with the evidence of the rule each one targets
            </SectionHeading>
            {open.length === 0 ? <p className="text-sm text-muted-foreground">No open proposals.</p> : null}
            {open.map((proposal) => (
              <OpenProposal key={proposal.id} proposal={proposal} scorer={byRule.get(proposal.ruleId)} />
            ))}
          </section>
          <section className="space-y-3">
            <SectionHeading title="Shipped proposals" count={shipped.length}>
              Before and after, failed re-checks first
            </SectionHeading>
            <ShippedProposals proposals={shipped} byRule={byRule} view={view} />
          </section>
        </>
      )}

      <p className="text-xs text-muted-foreground">
        {command === null ? <>Sample report, contract version {report.version}. </> : <>From <code className="font-mono">{command}</code>, contract version {report.version}, generated {dateTime(Date.parse(report.generatedAt))}. </>}
        {plural(report.coverage.rules ?? report.scorers.length, "rule")} scored
        {report.window === null ? "." : ` over ${plural(report.window.days, "day")}.`}
      </p>
    </div>
  );
}

function SectionHeading({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 className="flex items-baseline gap-2 text-sm font-medium">
        {title}
        {count === undefined ? null : <span className="font-mono text-xs text-muted-foreground">{count}</span>}
      </h2>
      {children === undefined ? null : <p className="text-xs text-muted-foreground">{children}</p>}
    </div>
  );
}

function Badge({ state, title }: { state: State; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-xs font-normal", TONES[state.tone])}>
      <Icon name={state.icon} className="size-3" aria-hidden />
      {state.label}
    </span>
  );
}

function ChangeClassBadge({ value }: { value: ChangeClass | null }) {
  const known = value === null ? null : CHANGE_CLASS[value];
  return (
    <span title={known?.title} className="inline-flex h-5 shrink-0 items-center rounded-md border border-border px-1.5 text-xs font-normal text-muted-foreground">
      {known?.label ?? "Change class unknown"}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

/** A value as its metric reads: durations for `…Ms`, counts otherwise. */
function metricText(metric: string, value: number | null): string {
  if (value === null) return "–";
  return metric.endsWith("Ms") ? compactDuration(value) : String(value);
}

function ScorerCard({ scorer, view }: { scorer: Scorer; view: View }) {
  const { threshold, successMeasure: measure } = scorer;
  const metrics = Object.entries(scorer.metrics ?? {});
  return (
    <article className="rounded-lg border border-border bg-card p-4" aria-label={scorer.name}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <h3 className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
          <span className="min-w-0 break-words">{scorer.name}</span>
          <Badge state={SCORER_STATE[scorer.status]} />
          <ChangeClassBadge value={scorer.allowedChangeClass} />
        </h3>
        <code className="break-all font-mono text-xs text-muted-foreground">{scorer.id}</code>
      </header>
      {scorer.signal === "" ? null : <p className="mt-1 text-xs text-muted-foreground">{scorer.signal}</p>}
      <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <dl className="space-y-2 text-sm">
          <Fact label="Current">
            <span className="font-mono">{metricText(threshold?.metric ?? "", scorer.currentValue)}</span>
            {threshold === null ? null : (
              <>
                {" "}· threshold {threshold.op === ">=" ? "≥" : threshold.op} {threshold.value} <code className="font-mono text-xs">{threshold.metric}</code>
              </>
            )}
          </Fact>
          <Fact label="Success measure">
            {measure === null ? "–" : `${measure.metric} ${measure.direction === "decrease" ? "falls" : measure.direction} by ${measure.targetDelta} within ${plural(measure.recheckDays, "day")}`}
          </Fact>
          <Fact label="Allowed changes">{scorer.allowedChanges.length === 0 ? "–" : scorer.allowedChanges.join(", ")}</Fact>
          {metrics.length === 0 ? null : (
            <Fact label="Metrics">
              <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                {metrics.map(([key, value]) => (
                  <span key={key} className="whitespace-nowrap">
                    {key} <span className="font-mono">{metricText(key, value)}</span>
                  </span>
                ))}
              </span>
            </Fact>
          )}
        </dl>
        <Trend scorer={scorer} view={view} />
      </div>
      {scorer.notes.length === 0 ? null : (
        <ul className="mt-3 space-y-0.5 text-xs text-muted-foreground">
          {scorer.notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      )}
      <Evidence rows={scorer.evidence} open={scorer.status === "fired"} />
    </article>
  );
}

function Trend({ scorer, view }: { scorer: Scorer; view: View }) {
  const { points, measure, bucket } = scorer.trend;
  if (points.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{scorer.status === "unavailable" ? "Unavailable" : "No trend in the window"}</p>;
  }
  const days = points.map((point) => point.day);
  const series: Series[] = [{ key: "value", label: measure ?? "Score", color: "var(--s1)", values: points.map((point) => point.value) }];
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs text-muted-foreground">
        Trend: {measure ?? "score"}, by {bucket}
      </p>
      {view === "tables" ? (
        <SeriesTable days={days} series={series} className="max-h-64 overflow-y-auto" />
      ) : (
        <LineChart days={days} series={series} label={`${scorer.name}: ${measure ?? "score"} by ${bucket}`} />
      )}
    </div>
  );
}

function Evidence({ rows, open, label = "Evidence" }: { rows: EvidenceRow[]; open: boolean; label?: string }) {
  if (rows.length === 0) return <p className="mt-3 text-xs text-muted-foreground">No evidence rows</p>;
  return (
    <details className="mt-3" open={open}>
      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
        {label} · {plural(rows.length, "row")}
      </summary>
      <EvidenceTables rows={rows} />
    </details>
  );
}

/** `timeLostMs` as "Time lost", `findingIds` as "Finding IDs". */
function fieldLabel(key: string): string {
  const words = key
    .replace(/(Ms|At)$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/\bids\b/, "IDs")
    .replace(/\bshas\b/, "SHAs");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function cellText(key: string, value: EvidenceValue): string {
  if (value === null) return "–";
  if (Array.isArray(value)) return value.length === 0 ? "–" : value.join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return metricText(key, value);
  if (key.endsWith("At") && Number.isFinite(Date.parse(value))) return dateTime(Date.parse(value));
  return value;
}

/** One table per kind of row, with the fields the rule asked for, in the report's order. */
function EvidenceTables({ rows }: { rows: EvidenceRow[] }) {
  const kinds = [...new Set(rows.map((row) => row.kind))];
  return (
    <div className="mt-2 space-y-3">
      {kinds.map((kind) => {
        const ofKind = rows.filter((row) => row.kind === kind);
        const fields = [...new Set(ofKind.flatMap((row) => Object.keys(row).filter((key) => key !== "kind")))];
        const numeric = new Set(fields.filter((field) => ofKind.every((row) => typeof row[field] === "number" || row[field] === undefined)));
        return (
          <div key={kind} className="overflow-x-auto">
            {kinds.length > 1 ? <h4 className="mb-1 text-xs font-medium">{KIND_LABELS[kind] ?? kind}</h4> : null}
            <table className="w-full min-w-[36rem] text-xs">
              <thead>
                <tr className="text-muted-foreground">
                  {fields.map((field) => (
                    <th key={field} className={cn("whitespace-nowrap py-1 pr-3 font-normal", numeric.has(field) ? "text-right" : "text-left")}>
                      {fieldLabel(field)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ofKind.map((row, index) => (
                  <tr key={index} className="border-t border-border align-top">
                    {fields.map((field) => (
                      <td key={field} className={cn("py-1.5 pr-3", numeric.has(field) ? "text-right font-mono" : "break-words")}>
                        {cellText(field, row[field] ?? null)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

function prText(pullRequest: Proposal["pullRequest"]): string | null {
  return pullRequest === null ? null : typeof pullRequest === "number" ? `#${pullRequest}` : pullRequest;
}

function ProposalHeader({ proposal }: { proposal: Proposal }) {
  return (
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 className="min-w-0 break-words text-sm font-medium">{proposal.title ?? proposal.id}</h3>
      <Badge state={PROPOSAL_STATE[proposal.status]} />
      <span className="text-xs text-muted-foreground">{[proposal.id, proposal.task, prText(proposal.pullRequest)].filter((part) => part !== null).join(" · ")}</span>
    </header>
  );
}

function OpenProposal({ proposal, scorer }: { proposal: Proposal; scorer: Scorer | undefined }) {
  const window = scorer?.successMeasure?.recheckDays;
  const changeClass = scorer?.allowedChangeClass ?? null;
  return (
    <article className="rounded-lg border border-border bg-card p-4" aria-label={proposal.title ?? proposal.id}>
      <ProposalHeader proposal={proposal} />
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <Fact label="Target">
          <span className="inline-flex flex-wrap items-center gap-2">
            {scorer?.name ?? proposal.ruleId}
            {scorer === undefined ? <Badge state={{ label: "Rule not in this report", tone: "muted", icon: "CircleHelp" }} /> : <Badge state={SCORER_STATE[scorer.status]} />}
          </span>
        </Fact>
        <Fact label="Success measure">{proposal.metric === null || proposal.targetDelta === null ? "–" : `${proposal.metric} falls by ${proposal.targetDelta}`}</Fact>
        <Fact label="Re-check">
          {proposal.recheckBy === null ? "Set when it ships" : dateTime(Date.parse(proposal.recheckBy))}
          {window === undefined ? "" : ` · the rule's window is ${plural(window, "day")}`}
        </Fact>
        <Fact label="Change">
          {changeClass === null ? "–" : CHANGE_CLASS[changeClass].label}
          {scorer === undefined || scorer.allowedChanges.length === 0 ? "" : `: ${scorer.allowedChanges.join(", ")}`}
        </Fact>
        <Fact label="Score now">
          <span className="font-mono">{metricText(proposal.metric ?? "", proposal.after)}</span>
        </Fact>
      </dl>
      {scorer === undefined ? null : <Evidence rows={scorer.evidence} open label={`Evidence from ${scorer.name}`} />}
    </article>
  );
}

function FailedCallout({ proposal, named = false }: { proposal: Proposal; named?: boolean }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs">
      <Icon name="TriangleAlert" className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden />
      <span>
        {named ? <span className="font-mono">{proposal.id} </span> : null}
        {named && proposal.title !== null ? <span>{proposal.title}: </span> : null}
        <span className="font-medium">Did not move its score by the re-check date. Revert it or close it out.</span>
      </span>
    </p>
  );
}

/** Before over after, scaled to the larger, beside the numbers that say it. */
function BeforeAfter({ before, after }: { before: number | null; after: number | null }) {
  if (before === null || after === null) return null;
  const top = Math.max(before, after, 0);
  const width = (value: number) => `${top > 0 ? (Math.max(0, value) / top) * 100 : 0}%`;
  return (
    <span className="grid w-28 gap-1" aria-hidden>
      <span className="h-1.5 rounded-sm bg-muted">
        <span className="block h-full rounded-sm bg-muted-foreground/50" style={{ width: width(before) }} />
      </span>
      <span className="h-1.5 rounded-sm bg-muted">
        <span className="block h-full rounded-sm" style={{ width: width(after), background: "var(--s1)" }} />
      </span>
    </span>
  );
}

function ShippedProposals({ proposals, byRule, view }: { proposals: Proposal[]; byRule: Map<string, Scorer>; view: View }) {
  if (proposals.length === 0) return <p className="text-sm text-muted-foreground">No shipped proposals yet.</p>;
  const ordered = [...proposals].sort((left, right) => SHIPPED_ORDER[left.status] - SHIPPED_ORDER[right.status]);
  const rule = (proposal: Proposal) => byRule.get(proposal.ruleId)?.name ?? proposal.ruleId;
  const when = (iso: string | null) => (iso === null ? "–" : dateTime(Date.parse(iso)));
  if (view === "tables") {
    return (
      <div className="space-y-2">
        {ordered
          .filter((proposal) => proposal.status === "failed_recheck")
          .map((proposal) => (
            <FailedCallout key={proposal.id} proposal={proposal} named />
          ))}
        <div className="overflow-x-auto rounded-lg border border-border bg-card p-4">
          <table className="w-full min-w-[40rem] text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="py-1 text-left font-normal">Proposal</th>
                <th className="px-2 py-1 text-left font-normal">Rule</th>
                <th className="px-2 py-1 text-right font-normal">Before</th>
                <th className="px-2 py-1 text-right font-normal">After</th>
                <th className="px-2 py-1 text-right font-normal">Fell by</th>
                <th className="px-2 py-1 text-right font-normal">Target</th>
                <th className="whitespace-nowrap px-2 py-1 text-left font-normal">Re-check by</th>
                <th className="py-1 pl-2 text-left font-normal">Result</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((proposal) => (
                <tr key={proposal.id} className="border-t border-border align-top">
                  <td className="py-1.5">
                    <span className="font-mono text-xs">{proposal.id}</span> <span>{proposal.title ?? ""}</span>
                  </td>
                  <td className="px-2 py-1.5">{rule(proposal)}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{metricText(proposal.metric ?? "", proposal.before)}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{metricText(proposal.metric ?? "", proposal.after)}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{metricText(proposal.metric ?? "", proposal.evidence.delta)}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{metricText(proposal.metric ?? "", proposal.targetDelta)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-xs">{when(proposal.recheckBy)}</td>
                  <td className="py-1.5 pl-2">
                    <Badge state={PROPOSAL_STATE[proposal.status]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  return (
    <ul className="space-y-2">
      {ordered.map((proposal) => (
        <li key={proposal.id} className="rounded-lg border border-border bg-card p-3">
          <ProposalHeader proposal={proposal} />
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="font-mono text-sm">
              {metricText(proposal.metric ?? "", proposal.before)} → {metricText(proposal.metric ?? "", proposal.after)}
            </span>
            <BeforeAfter before={proposal.before} after={proposal.after} />
            {proposal.evidence.reason === "" ? null : <span className="text-xs text-muted-foreground">{proposal.evidence.reason}</span>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {[rule(proposal), proposal.metric, proposal.shippedAt === null ? null : `Shipped ${when(proposal.shippedAt)}`, proposal.recheckBy === null ? null : `Re-check by ${when(proposal.recheckBy)}`]
              .filter((part) => part !== null)
              .join(" · ")}
          </p>
          {proposal.status === "failed_recheck" ? (
            <div className="mt-2">
              <FailedCallout proposal={proposal} />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
