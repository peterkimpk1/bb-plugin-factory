// Dashboard: renders the metrics document the project's metrics command
// prints. It computes no metric of its own.
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import sampleDocument from "../fixtures/metrics-v1.json";
import { parseMetrics, type CycleStat, type Metrics } from "../metrics";
import type { CommandState, DashboardView } from "../contract";
import { LineChart, Legend, SeriesTable, StackedBars, type Series } from "./charts";
import { ago, compactDuration, dateTime, plural, shortDay } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { EmptyState, Listbox, Spinner, Tabs } from "./parts";

/**
 * Categorical slots 1–4 and two status hues from the validated reference
 * palette, light and dark. Adjacent pairs pass the colorblind checks in both
 * modes; slots 2–4 sit under 3:1 on a light surface, so every chart has a
 * table view.
 */
const PALETTE =
  "[--s1:#257de0] [--s2:#f47230] [--s3:#00b894] [--s4:#f2a600] dark:[--s1:#338ced] dark:[--s2:#e76624] dark:[--s3:#00a888] dark:[--s4:#d28e05] [--good:#0aac23] [--critical:#dc3c3d]";

type View = "charts" | "tables";

export function DashboardPage({ projectId }: { projectId: string | null }) {
  const host = useHost();
  const now = useNow();
  const { data, error, loading, reload } = useLoad(() => host.dashboardGet(projectId), [projectId]);
  const [tab, setTab] = useState<"productivity" | "spending">("productivity");
  const [view, setView] = useState<View>("charts");
  const [hostId, setHostId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  if (data === undefined) {
    return loading ? <Spinner label="Reading the dashboard" /> : <EmptyState icon="CloudOff" title="The dashboard could not be read">{error}</EmptyState>;
  }
  const state = data.hosts.find((entry) => entry.hostId === hostId) ?? data.hosts.find((entry) => entry.output !== null) ?? data.hosts[0] ?? null;
  const refresh = async () => {
    if (data.projectId === null) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      await host.dashboardRefresh(data.projectId);
      reload();
    } catch (cause) {
      setRefreshError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRefreshing(false);
    }
  };
  const busy = refreshing || data.refreshing;

  return (
    <div className={cn("space-y-4", PALETTE)}>
      <div className="flex flex-wrap items-center gap-2">
        {data.projects.length === 0 ? null : (
          <Listbox
            label="Project"
            icon="FolderGit2"
            value={data.projectId ?? ""}
            options={data.projects.map((project) => ({ value: project.id, label: project.name, hint: project.configured ? undefined : "No metrics command set" }))}
            onChange={(next) => host.go({ page: "dashboard", projectId: next })}
          />
        )}
        {data.hosts.length > 1 ? (
          <Listbox label="Machine" icon="Monitor" value={state?.hostId ?? ""} options={data.hosts.map((entry) => ({ value: entry.hostId, label: entry.hostLabel }))} onChange={setHostId} />
        ) : null}
        <span className="text-xs text-muted-foreground">
          {data.command === null ? "No metrics command set" : state?.ranAt == null ? "Not run yet" : `Ran ${ago(state.ranAt, now)} on ${state.hostLabel}`}
          {state?.ranAt != null ? " · runs hourly" : ""}
        </span>
        <Button className="ml-auto" size="sm" disabled={data.command === null || busy} onClick={() => void refresh()}>
          <Icon name="RefreshCw" className={cn(busy ? "animate-spin" : null)} aria-hidden />
          {busy ? "Refreshing" : "Refresh"}
        </Button>
      </div>
      {refreshError === null ? null : <p className="text-sm text-destructive">{refreshError}</p>}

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
        {tab === "productivity" ? (
          <div className="mb-1 inline-flex rounded-md border border-border p-0.5" role="group" aria-label="Show as">
            {(["charts", "tables"] as const).map((entry) => (
              <button
                key={entry}
                type="button"
                aria-pressed={view === entry}
                onClick={() => setView(entry)}
                className={cn("h-7 cursor-pointer rounded-sm px-2.5 text-xs", view === entry ? "bg-state-active text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {entry === "charts" ? "Charts" : "Tables"}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {tab === "spending" ? (
        <EmptyState icon="Wallet" title="No spending yet">
          The metrics contract has no spending section. This tab fills in when the metrics command reports one.
        </EmptyState>
      ) : (
        <Productivity data={data} state={state} view={view} />
      )}
    </div>
  );
}

function Productivity({ data, state, view }: { data: DashboardView; state: CommandState | null; view: View }) {
  const parsed = useMemo(() => (state?.output == null ? null : parseMetrics(state.output)), [state?.output]);
  const project = data.projects.find((entry) => entry.id === data.projectId);
  if (data.command === null) {
    return (
      <div className="space-y-4">
        <div className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm">
          <Icon name="TriangleAlert" className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="font-medium">Sample data, not {project?.name ?? "this project"}</p>
            <p className="text-muted-foreground">
              These numbers are the metrics contract&apos;s example document. Live numbers replace them once the project has a metrics command (FV-7). Set it under Settings, Factory, Project commands, for example{" "}
              <code className="break-all font-mono text-xs">{`{"project": "${data.projectId ?? "proj_…"}", "metrics": "npm run metrics:factory -- --since 7d --json"}`}</code>.
            </p>
          </div>
        </div>
        {SAMPLE.ok ? <MetricsView metrics={SAMPLE.metrics} view={view} error={null} command={null} /> : null}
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
  return <MetricsView metrics={parsed.metrics} view={view} error={state?.error ?? null} command={data.command} />;
}

/** The contract's example document, shown (and labelled) until a project has a metrics command. */
const SAMPLE = parseMetrics(JSON.stringify(sampleDocument));

function MetricsView({ metrics, view, error, command }: { metrics: Metrics; view: View; error: string | null; command: string | null }) {
  const { days } = metrics.series;
  const runsStarted = metrics.series.runsStarted.reduce((sum, value) => sum + value, 0);
  const prs: Series[] = [
    { key: "opened", label: "Opened", color: "var(--s1)", values: metrics.series.prsOpened },
    { key: "merged", label: "Merged", color: "var(--s2)", values: metrics.series.prsMerged },
  ];
  const turns: Series[] = (["start", "steer", "recover", "review"] as const).map((kind, index) => ({
    key: kind,
    label: kind === "start" ? "Starts" : kind === "steer" ? "Steers" : kind === "recover" ? "Recoveries" : "Reviews",
    color: `var(--s${index + 1})`,
    values: metrics.series.humanTurns.map((day) => day[kind]),
  }));
  const verification: Series[] = [
    { key: "passed", label: "Passed", color: "var(--good)", values: metrics.series.verification.map((day) => day.passed) },
    { key: "failed", label: "Failed", color: "var(--critical)", values: metrics.series.verification.map((day) => day.failed) },
  ];
  const runs: Series[] = [{ key: "runs", label: "Runs started", color: "var(--s1)", values: metrics.series.runsStarted }];
  const windowText = days.length === 0 ? "" : `${shortDay(days[0]!)} – ${shortDay(days.at(-1)!)}`;

  return (
    <div className="space-y-4">
      {error === null ? null : (
        <p className="flex items-center gap-2 text-xs text-destructive">
          <Icon name="TriangleAlert" className="size-3.5 shrink-0" aria-hidden />
          The last run failed ({error}). Showing the last good result.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="PRs opened" value={String(metrics.totals.prsOpened)} note={windowText} />
        <Stat label="PRs merged" value={String(metrics.totals.prsMerged)} note={windowText} />
        <Stat label="Your turns per merged PR" value={metrics.totals.humanTurnsPerMergedPr === null ? "–" : metrics.totals.humanTurnsPerMergedPr.toFixed(1)} note="Starts, steers, recoveries and reviews" />
        <Stat label="Runs started" value={String(runsStarted)} note={windowText} />
      </div>

      <Card title="Median cycle time">
        <div className="grid grid-cols-2 divide-border lg:grid-cols-4 lg:divide-x">
          <Cycle label="Kickoff to PR" stat={metrics.cycleTime.kickoffToPr} />
          <Cycle label="PR to ready" stat={metrics.cycleTime.prToReady} />
          <Cycle label="Ready to merge" stat={metrics.cycleTime.readyToMerge} />
          <Cycle label="Kickoff to merge" stat={metrics.cycleTime.kickoffToMerge} />
        </div>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <ChartCard title="Pull requests" series={prs} days={days} view={view} kind="line" />
        <ChartCard title="Your turns by kind" series={turns} days={days} view={view} kind="bars" />
        <ChartCard title="Verification commands" series={verification} days={days} view={view} kind="bars" />
        <ChartCard title="Runs started" series={runs} days={days} view={view} kind="bars" />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="Verification by requirement">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="py-1 text-left font-normal">Requirement</th>
                <th className="px-2 py-1 text-right font-normal">Runs</th>
                <th className="px-2 py-1 text-right font-normal">Failed</th>
                <th className="px-2 py-1 text-right font-normal">Median</th>
                <th className="py-1 pl-2 text-right font-normal">Lease wait</th>
              </tr>
            </thead>
            <tbody>
              {metrics.verificationByRequirement.map((row) => (
                <tr key={row.requirement} className="border-t border-border">
                  <td className="py-1.5">
                    <span className="block">{row.requirement}</span>
                    <span className="block font-mono text-xs text-muted-foreground">{row.script}</span>
                  </td>
                  <td className="px-2 text-right font-mono">{row.runs}</td>
                  <td className={cn("px-2 text-right font-mono", row.failed > 0 ? "text-destructive" : null)}>{row.failed}</td>
                  <td className="px-2 text-right font-mono">{compactDuration(row.medianMs)}</td>
                  <td className="pl-2 text-right font-mono">{compactDuration(row.leaseWaitMedianMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Runs by seat">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="py-1 text-left font-normal">Seat</th>
                <th className="px-2 py-1 text-left font-normal">Model</th>
                <th className="py-1 text-right font-normal">Runs</th>
              </tr>
            </thead>
            <tbody>
              {metrics.runsBySeat.map((row) => (
                <tr key={`${row.seat}-${row.model}`} className="border-t border-border">
                  <td className="py-1.5">{row.seat}</td>
                  <td className="px-2 font-mono text-xs">{row.model}</td>
                  <td className="text-right font-mono">{row.runs}</td>
                </tr>
              ))}
            </tbody>
          </table>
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

function Card({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-xs text-muted-foreground">{label}</h2>
      <div className="mt-1 font-mono text-2xl">{value}</div>
      <div className="mt-1 truncate text-xs text-muted-foreground">{note}</div>
    </section>
  );
}

function Cycle({ label, stat }: { label: string; stat: CycleStat }) {
  return (
    <div className="px-3 py-2 first:pl-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono text-2xl">{compactDuration(stat.medianMs)}</div>
      <div className="mt-1 text-xs text-muted-foreground">
        {stat.p75Ms === null ? "" : `p75 ${compactDuration(stat.p75Ms)}`}
        {stat.n === null ? "" : `${stat.p75Ms === null ? "" : " · "}${plural(stat.n, "PR")}`}
      </div>
    </div>
  );
}

function ChartCard({ title, series, days, view, kind }: { title: string; series: Series[]; days: string[]; view: View; kind: "line" | "bars" }) {
  const total = series.map((entry) => `${entry.label} ${entry.values.reduce((sum, value) => sum + value, 0)}`).join(", ");
  return (
    <Card title={title} actions={view === "charts" ? <Legend series={series} /> : null}>
      {view === "tables" ? (
        <SeriesTable days={days} series={series} />
      ) : kind === "line" ? (
        <LineChart days={days} series={series} label={`${title}: ${total}`} />
      ) : (
        <StackedBars days={days} series={series} label={`${title}: ${total}`} />
      )}
    </Card>
  );
}
