// Dashboard: renders the metrics document the project's metrics command
// prints, under a two-line header (dashboard-header.tsx). It computes no
// metric of its own.
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import sampleDocument from "../fixtures/metrics-v1.json";
import { dashboardSources, METRICS_COMMAND_EXAMPLE, parseMetrics, type CycleStat, type DashboardSources, type HostReport, type Metrics, type VerificationSource } from "../metrics";
import type { CommandState, DashboardView } from "../contract";
import type { Series } from "./charts";
import { Card, ChartCard, listOf, PALETTE, reportedBy, SampleBanner, sectionMetrics, shownState, Stat, useRefresh, windowOf, type View } from "./dashboard-parts";
import { DashboardHeader, type DashboardTab } from "./dashboard-header";
import { reportNotes } from "./dashboard-notes";
import { compactDuration, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { EmptyState, Spinner } from "./parts";
import { RangePicker, useSharedRange } from "./range-picker";
import { ScorersView, SpendingView } from "./spending-view";
import { DEFAULT_RANGE_KEY, parseRangeKey, rangeLabel } from "../range";

export function DashboardPage({ projectId }: { projectId: string | null }) {
  const host = useHost();
  const now = useNow();
  const [range, pickRange] = useSharedRange();
  const { data, error, loading, reload } = useLoad(`dashboard_get:${projectId}:${range}`, () => host.dashboardGet(projectId, range));
  const [tab, setTab] = useState<DashboardTab>("productivity");
  const [view, setView] = useState<View>("charts");
  const [hostId, setHostId] = useState<string | null>(null);
  const refresh = useRefresh((id) => host.dashboardRefresh(id, range), reload);

  if (data === undefined) {
    return loading ? <Spinner label="Reading the dashboard" /> : <EmptyState icon="CloudOff" title="The dashboard could not be read">{error}</EmptyState>;
  }
  const state = shownState(data, hostId);
  return (
    <DashboardScreen
      data={data}
      state={state}
      now={now}
      tab={tab}
      onTab={setTab}
      view={view}
      range={data.command === null ? null : <RangePicker value={range} onChange={pickRange} />}
      info={{
        busy: refresh.refreshing || data.refreshing,
        schedule: range === DEFAULT_RANGE_KEY || !data.rangeApplies ? " · runs hourly" : "",
        view,
        onView: setView,
        onHost: setHostId,
        onProject: (next) => host.go({ page: "dashboard", projectId: next }),
        onRefresh: () => void refresh.run(data.projectId),
      }}
      refreshError={refresh.error}
      pulling={data.refreshing || refresh.refreshing ? rangeLabel(parseRangeKey(data.rangeApplies ? range : DEFAULT_RANGE_KEY) ?? parseRangeKey(DEFAULT_RANGE_KEY)!) : null}
      rangeNotTaken={data.command === null || data.rangeApplies || range === DEFAULT_RANGE_KEY ? null : rangeLabel(parseRangeKey(range) ?? parseRangeKey(DEFAULT_RANGE_KEY)!)}
    />
  );
}

/** The header and one tab of the report on screen: the sample document until the project has a metrics command. */
function DashboardScreen({
  data,
  state,
  now,
  tab,
  onTab,
  view,
  range,
  info,
  refreshError,
  pulling,
  rangeNotTaken,
}: {
  data: DashboardView;
  state: CommandState | null;
  now: number;
  tab: DashboardTab;
  onTab: (tab: DashboardTab) => void;
  view: View;
  range: ReactNode;
  info: Omit<Parameters<typeof DashboardHeader>[0]["info"], "notes">;
  refreshError: string | null;
  /** The range whose run is going, while one is. */
  pulling: string | null;
  rangeNotTaken: string | null;
}) {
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
  let body: ReactNode;
  let shown: { metrics: Metrics; sources: DashboardSources; reports: readonly HostReport[] } | null = null;
  if (data.command === null) {
    if (SAMPLE.ok) shown = { metrics: SAMPLE.metrics, sources: SAMPLE_SOURCES!, reports: SAMPLE_REPORTS };
  } else if (parsed !== null && parsed.ok) {
    const own: HostReport = { hostId: state?.hostId ?? "", hostLabel: state?.hostLabel ?? "", metrics: parsed.metrics };
    shown = { metrics: parsed.metrics, sources: dashboardSources(own, reports), reports: reports.some((report) => report.hostId === own.hostId) ? reports : [own, ...reports] };
  }
  if (shown === null) {
    body =
      data.command === null ? null : pulling !== null ? (
        <Spinner label={`Pulling metrics · ${pulling}`} />
      ) : (
        <EmptyState icon="TriangleAlert" title={state?.ranAt == null ? "The metrics command has not run yet" : "No metrics to show"}>
          <span className="block">{parsed !== null && !parsed.ok ? parsed.error : (state?.error ?? "Open the info button and press Refresh to run it now.")}</span>
          <code className="mt-2 block font-mono text-xs">{data.command}</code>
        </EmptyState>
      );
  } else {
    body = tab === "spending" ? <SpendingView {...shown} view={view} /> : tab === "scorers" ? <ScorersView {...shown} /> : <MetricsView {...shown} view={view} />;
  }
  const notes = reportNotes({
    refreshError,
    runError: data.command === null ? null : (state?.error ?? null),
    rangeNotTaken,
    command: data.command,
    metrics: shown?.metrics ?? null,
    sources: shown?.sources ?? null,
    reports: shown?.reports ?? [],
  });
  return (
    <div className={cn("space-y-4", PALETTE)}>
      <DashboardHeader data={data} state={state} now={now} tab={tab} onTab={onTab} range={range} info={{ ...info, notes }} />
      {data.command === null ? (
        <SampleBanner title={`Sample data, not ${project?.name ?? "this project"}`}>
          These numbers are the metrics contract&apos;s example document. Live numbers replace them once the project has a metrics command (FV-7). Set it under Settings, Factory, Project commands, for example{" "}
          <code className="break-all font-mono text-xs">{`{"project": "${data.projectId ?? "proj_…"}", "metrics": "${METRICS_COMMAND_EXAMPLE}"}`}</code>.
        </SampleBanner>
      ) : null}
      {body}
    </div>
  );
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

function MetricsView({ metrics, sources, view }: { metrics: Metrics; sources: DashboardSources; view: View }) {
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
  const byHost = checks.hosts.length > 1;
  const checkRows = [...checks.rows].sort((a, b) => a.requirement.localeCompare(b.requirement) || a.hostLabel.localeCompare(b.hostLabel));

  return (
    <div className="space-y-4">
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
