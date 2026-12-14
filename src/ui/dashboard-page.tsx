// Dashboard: renders the metrics document the project's metrics command
// prints. It computes no metric of its own.
import { useMemo, useState } from "react";
import { Icon } from "./icon";
import { cn } from "@/lib/utils";
import sampleDocument from "../fixtures/metrics-v1.json";
import { dashboardSources, METRICS_COMMAND_EXAMPLE, parseMetrics, type CycleStat, type DashboardSources, type HostReport, type Metrics, type VerificationSource } from "../metrics";
import type { CommandState, DashboardView } from "../contract";
import type { Series } from "./charts";
import { Card, ChartCard, CommandBar, listOf, PALETTE, reportedBy, SampleBanner, sectionMetrics, shownState, Stat, useRefresh, ViewToggle, windowOf, type View } from "./dashboard-parts";
import { compactDuration, dateTime, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { EmptyState, Spinner, Tabs } from "./parts";
import { RangePicker } from "./range-picker";
import { SpendingView } from "./spending-view";
import { DEFAULT_RANGE_KEY, parseRangeKey, rangeLabel } from "../range";

/** The range last picked, so leaving the Dashboard and coming back keeps it. Memory only; a reload starts at the last 7 days. */
let lastRange = DEFAULT_RANGE_KEY;

export function DashboardPage({ projectId }: { projectId: string | null }) {
  const host = useHost();
  const now = useNow();
  const [range, setRange] = useState(lastRange);
  const { data, error, loading, reload } = useLoad(`dashboard_get:${projectId}:${range}`, () => host.dashboardGet(projectId, range));
  const [tab, setTab] = useState<"productivity" | "spending">("productivity");
  const [view, setView] = useState<View>("charts");
  const [hostId, setHostId] = useState<string | null>(null);
  const refresh = useRefresh((id) => host.dashboardRefresh(id, range), reload);
  const pickRange = (key: string) => {
    lastRange = key;
    setRange(key);
  };

  if (data === undefined) {
    return loading ? <Spinner label="Reading the dashboard" /> : <EmptyState icon="CloudOff" title="The dashboard could not be read">{error}</EmptyState>;
  }
  const state = shownState(data, hostId);

  return (
    <div className={cn("space-y-4", PALETTE)}>
      <CommandBar
        view={data}
        state={state}
        now={now}
        unset="No metrics command set"
        busy={refresh.refreshing || data.refreshing}
        error={refresh.error}
        onProject={(next) => host.go({ page: "dashboard", projectId: next })}
        onHost={setHostId}
        onRefresh={() => void refresh.run(data.projectId)}
        schedule={range === DEFAULT_RANGE_KEY || !data.rangeApplies ? " · runs hourly" : ""}
      >
        {data.command === null ? null : <RangePicker value={range} onChange={pickRange} />}
      </CommandBar>
      {data.command === null || data.rangeApplies || range === DEFAULT_RANGE_KEY ? null : (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Icon name="TriangleAlert" className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            The metrics command sets its own window, so these are its numbers, not {rangeLabel(parseRangeKey(range) ?? parseRangeKey(DEFAULT_RANGE_KEY)!).toLowerCase()}. Put{" "}
            <code className="font-mono">{"{since}"}</code> and <code className="font-mono">{"{until}"}</code> in it to pick a range.
          </span>
        </p>
      )}

      <div className="flex items-end justify-between gap-3">
        <Tabs
          value={tab}
          tabs={[
            { value: "productivity", label: "Productivity" },
            { value: "spending", label: "Spending" },
          ]}
          onChange={setTab}
          className="flex-1"
        />
        <ViewToggle view={view} onChange={setView} />
      </div>

      <DashboardBody data={data} state={state} view={view} tab={tab} />
    </div>
  );
}

/** One tab of the report on screen: the sample document until the project has a metrics command. */
function DashboardBody({ data, state, view, tab }: { data: DashboardView; state: CommandState | null; view: View; tab: "productivity" | "spending" }) {
  const parsed = useMemo(() => (state?.output == null ? null : parseMetrics(state.output)), [state?.output]);
  // Every machine's last good report: a section one report leaves out comes from another that has it.
  const reports = useMemo(
    () =>
      data.hosts.flatMap((entry): HostReport[] => {
        const report = entry.output === null ? null : parseMetrics(entry.output);
        return report !== null && report.ok ? [{ hostId: entry.hostId, hostLabel: entry.hostLabel, metrics: report.metrics }] : [];
      }),
    [data.hosts],
  );
  const project = data.projects.find((entry) => entry.id === data.projectId);
  if (data.command === null) {
    return (
      <div className="space-y-4">
        <SampleBanner title={`Sample data, not ${project?.name ?? "this project"}`}>
          These numbers are the metrics contract&apos;s example document. Live numbers replace them once the project has a metrics command (FV-7). Set it under Settings, Factory, Project commands, for example{" "}
          <code className="break-all font-mono text-xs">{`{"project": "${data.projectId ?? "proj_…"}", "metrics": "${METRICS_COMMAND_EXAMPLE}"}`}</code>.
        </SampleBanner>
        {SAMPLE.ok ? <TabView tab={tab} metrics={SAMPLE.metrics} sources={SAMPLE_SOURCES!} reports={SAMPLE_REPORTS} view={view} error={null} command={null} /> : null}
      </div>
    );
  }
  if (parsed === null || !parsed.ok) {
    return (
      <EmptyState icon="TriangleAlert" title={state?.ranAt == null ? "The metrics command has not run yet" : "No metrics to show"}>
        <span className="block">{parsed !== null && !parsed.ok ? parsed.error : (state?.error ?? "Press Refresh to run it now.")}</span>
        <code className="mt-2 block font-mono text-xs">{data.command}</code>
      </EmptyState>
    );
  }
  const shown: HostReport = { hostId: state?.hostId ?? "", hostLabel: state?.hostLabel ?? "", metrics: parsed.metrics };
  const sources = dashboardSources(shown, reports);
  const all = reports.some((report) => report.hostId === shown.hostId) ? reports : [shown, ...reports];
  return <TabView tab={tab} metrics={parsed.metrics} sources={sources} reports={all} view={view} error={state?.error ?? null} command={data.command} />;
}

type TabProps = { metrics: Metrics; sources: DashboardSources; reports: readonly HostReport[]; view: View; error: string | null; command: string | null };
function TabView({ tab, ...props }: TabProps & { tab: "productivity" | "spending" }) {
  return tab === "spending" ? <SpendingView {...props} /> : <MetricsView {...props} />;
}

/** The contract's example document, shown (and labelled) until a project has a metrics command. */
const SAMPLE = parseMetrics(JSON.stringify(sampleDocument));
const SAMPLE_REPORTS: HostReport[] = SAMPLE.ok ? [{ hostId: "sample", hostLabel: "Sample", metrics: SAMPLE.metrics }] : [];
const SAMPLE_SOURCES = SAMPLE.ok ? dashboardSources(SAMPLE_REPORTS[0]!, []) : null;

const NO_STAT: CycleStat = { medianMs: null, p75Ms: null, n: null };
/** Which hosts the verification total covers, and which are missing from it. */
function verificationNote(source: VerificationSource): string | null {
  if (source.hosts.length === 0) return null;
  if (source.missing.length === 0) return source.hosts.length > 1 ? `Total of ${listOf(source.hosts)}` : null;
  return `${listOf(source.hosts)} only; ${listOf(source.missing.map((entry) => entry.hostLabel))} unavailable`;
}

function MetricsView({ metrics, sources, view, error, command }: TabProps) {
  // Each section comes whole from one report that has it complete, or (verification) from the hosts that do.
  // A section a report marks unavailable holds zeros, which are never drawn.
  const pr = sectionMetrics(sources.pullRequests, metrics);
  const prNote = reportedBy(sources.pullRequests);
  const bb = sectionMetrics(sources.bbActivity, metrics);
  const bbNote = reportedBy(sources.bbActivity);
  // Turns per merged PR and the kickoff times need both sources from one report.
  const both = sectionMetrics(sources.bbActivityAndPullRequests, metrics);
  const bothNote = reportedBy(sources.bbActivityAndPullRequests);
  const checks = sources.verification;
  const checksNote = verificationNote(checks);
  // The banner names the joint figures only when they are all that is missing; otherwise a missing source already says it.
  const jointOnly = sources.bbActivityAndPullRequests.kind === "unavailable" && sources.pullRequests.kind !== "unavailable" && sources.bbActivity.kind !== "unavailable";
  const nowhere = [
    sources.pullRequests.kind === "unavailable" ? "pull requests" : null,
    sources.bbActivity.kind === "unavailable" ? "BB activity" : null,
    jointOnly ? "turns per merged PR and the kickoff times" : null,
    checks.hosts.length === 0 ? "verification" : null,
  ].filter((name): name is string => name !== null);
  const nowhereNotes = [
    ...new Set([
      ...(sources.pullRequests.kind === "unavailable" ? sources.pullRequests.notes : []),
      ...(sources.bbActivity.kind === "unavailable" ? sources.bbActivity.notes : []),
      ...(jointOnly && sources.bbActivityAndPullRequests.kind === "unavailable" ? sources.bbActivityAndPullRequests.notes : []),
      ...(checks.hosts.length === 0 ? checks.missing.flatMap((entry) => entry.notes) : []),
    ]),
  ];
  const runsStarted = bb === null ? null : bb.series.runsStarted.reduce((sum, value) => sum + value, 0);
  const prs: Series[] = [
    { key: "opened", label: "Opened", color: "var(--s1)", values: pr?.series.prsOpened ?? [] },
    { key: "merged", label: "Merged", color: "var(--s2)", values: pr?.series.prsMerged ?? [] },
  ];
  const turns: Series[] = (["start", "steer", "recover", "review"] as const).map((kind, index) => ({
    key: kind,
    label: kind === "start" ? "Starts" : kind === "steer" ? "Steers" : kind === "recover" ? "Recoveries" : "Reviews",
    color: `var(--s${index + 1})`,
    values: (bb?.series.humanTurns ?? []).map((day) => day[kind]),
  }));
  const verification: Series[] = [
    { key: "passed", label: "Passed", color: "var(--good)", values: checks.series.map((day) => day.passed) },
    { key: "failed", label: "Failed", color: "var(--critical)", values: checks.series.map((day) => day.failed) },
  ];
  const runs: Series[] = [{ key: "runs", label: "Runs started", color: "var(--s1)", values: bb?.series.runsStarted ?? [] }];
  const days = metrics.series.days;
  const byHost = checks.hosts.length > 1;
  const checkRows = [...checks.rows].sort((a, b) => a.requirement.localeCompare(b.requirement) || a.hostLabel.localeCompare(b.hostLabel));

  return (
    <div className="space-y-4">
      {error === null ? null : (
        <p className="flex items-center gap-2 text-xs text-destructive">
          <Icon name="TriangleAlert" className="size-3.5 shrink-0" aria-hidden />
          The last run failed ({error}). Showing the last good result.
        </p>
      )}
      {nowhere.length === 0 ? null : (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Icon name="CloudOff" className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            No machine reported {listOf(nowhere)} in full, so {nowhere.length === 1 && !jointOnly ? "it reads" : "they read"} unavailable.
            {nowhereNotes.length === 0 ? "" : ` ${nowhereNotes.join(" ")}`}
          </span>
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="PRs opened" value={pr === null ? "–" : String(pr.totals.prsOpened)} note={pr === null ? "Unavailable" : (prNote ?? windowOf(pr.series.days))} />
        <Stat label="PRs merged" value={pr === null ? "–" : String(pr.totals.prsMerged)} note={pr === null ? "Unavailable" : (prNote ?? windowOf(pr.series.days))} />
        <Stat
          label="Your turns per merged PR"
          value={both?.totals.humanTurnsPerMergedPr == null ? "–" : both.totals.humanTurnsPerMergedPr.toFixed(1)}
          note={both === null ? "Unavailable" : (bothNote ?? "Starts, steers, recoveries and reviews")}
        />
        <Stat label="Runs started" value={runsStarted === null ? "–" : String(runsStarted)} note={bb === null ? "Unavailable" : (bbNote ?? windowOf(bb.series.days))} />
      </div>

      <Card title="Median cycle time">
        <div className="grid grid-cols-2 divide-border lg:grid-cols-4 lg:divide-x">
          <Cycle label="Kickoff to PR" stat={both?.cycleTime.kickoffToPr ?? NO_STAT} note={both === null ? "Unavailable" : bothNote} />
          <Cycle label="PR to ready" stat={pr?.cycleTime.prToReady ?? NO_STAT} note={pr === null ? "Unavailable" : prNote} />
          <Cycle label="Ready to merge" stat={pr?.cycleTime.readyToMerge ?? NO_STAT} note={pr === null ? "Unavailable" : prNote} />
          <Cycle label="Kickoff to merge" stat={both?.cycleTime.kickoffToMerge ?? NO_STAT} note={both === null ? "Unavailable" : bothNote} />
        </div>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <ChartCard title="Pull requests" series={prs} days={pr?.series.days ?? []} view={view} kind="line" source={prNote} unavailable={pr === null} />
        <ChartCard title="Your turns by kind" series={turns} days={bb?.series.days ?? []} view={view} kind="bars" source={bbNote} unavailable={bb === null} />
        <ChartCard title="Verification commands" series={verification} days={checks.days} view={view} kind="bars" source={checksNote} unavailable={checks.hosts.length === 0} />
        <ChartCard title="Runs started" series={runs} days={bb?.series.days ?? []} view={view} kind="bars" source={bbNote} unavailable={bb === null} />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="Verification by requirement" subtitle={checksNote}>
          {checks.hosts.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Unavailable</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-muted-foreground">
                  <th className="py-1 text-left font-normal">Requirement</th>
                  {byHost ? <th className="px-2 py-1 text-left font-normal">Machine</th> : null}
                  <th className="px-2 py-1 text-right font-normal">Runs</th>
                  <th className="px-2 py-1 text-right font-normal">Failed</th>
                  <th className="px-2 py-1 text-right font-normal">Median</th>
                  <th className="py-1 pl-2 text-right font-normal">Lease wait</th>
                </tr>
              </thead>
              <tbody>
                {checkRows.map((row) => (
                  <tr key={`${row.requirement}-${row.hostLabel}`} className="border-t border-border">
                    <td className="py-1.5">
                      <span className="block">{row.requirement}</span>
                      <span className="block font-mono text-xs text-muted-foreground">{row.script}</span>
                    </td>
                    {byHost ? <td className="px-2 text-xs">{row.hostLabel}</td> : null}
                    <td className="px-2 text-right font-mono">{row.runs}</td>
                    <td className={cn("px-2 text-right font-mono", row.failed > 0 ? "text-destructive" : null)}>{row.failed}</td>
                    <td className="px-2 text-right font-mono">{compactDuration(row.medianMs)}</td>
                    <td className="pl-2 text-right font-mono">{compactDuration(row.leaseWaitMedianMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {checks.hosts.length === 0
            ? null
            : checks.missing.map((entry) => (
                <p key={entry.hostLabel} className="mt-2 text-xs text-muted-foreground">
                  {entry.hostLabel} reported no verification{entry.notes.length === 0 ? "." : `: ${entry.notes.join(" ")}`}
                </p>
              ))}
        </Card>
        <Card title="Runs by seat" subtitle={bbNote}>
          {bb === null ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Unavailable</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-muted-foreground">
                  <th className="py-1 text-left font-normal">Seat</th>
                  <th className="px-2 py-1 text-left font-normal">Model</th>
                  <th className="py-1 text-right font-normal">Runs</th>
                </tr>
              </thead>
              <tbody>
                {bb.runsBySeat.map((row) => (
                  <tr key={`${row.seat}-${row.model}`} className="border-t border-border">
                    <td className="py-1.5">{row.seat}</td>
                    <td className="px-2 font-mono text-xs">{row.model}</td>
                    <td className="text-right font-mono">{row.runs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <p className="text-xs text-muted-foreground">
        {command === null ? <>Sample document, contract version {metrics.version}. </> : <>From <code className="font-mono">{command}</code>, contract version {metrics.version}, generated {dateTime(Date.parse(metrics.generatedAt))}. </>}
        {metrics.hosts.length === 0 ? null : <>Machines: {metrics.hosts.map((entry) => `${entry.label}${entry.ok ? "" : " (failed)"}`).join(", ")}. </>}
        {plural(days.length, "day")} in the window.
      </p>
    </div>
  );
}

function Cycle({ label, stat, note }: { label: string; stat: CycleStat; note: string | null }) {
  const detail = [stat.p75Ms === null ? null : `p75 ${compactDuration(stat.p75Ms)}`, stat.n === null ? null : plural(stat.n, "PR"), note].filter(Boolean).join(" · ");
  return (
    <div className="px-3 py-2 first:pl-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono text-2xl">{compactDuration(stat.medianMs)}</div>
      <div className="mt-1 text-xs text-muted-foreground">{detail}</div>
    </div>
  );
}
