// The pieces the dashboard's tabs and Engineering are built from: the bar
// over a page that renders a project command, cards, stat tiles, a chart card
// with its table view, and the words for where a section came from.
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CommandState, CommandView } from "../contract";
import type { Metrics, SectionSource } from "../metrics";
import { LineChart, Legend, SeriesTable, StackedBars, type Format, type Series } from "./charts";
import { ago, shortDay } from "./format";
import { Icon } from "./icon";
import { Listbox } from "./parts";

export type View = "charts" | "tables";

/**
 * Categorical slots 1–4 and two status hues from the validated reference
 * palette, light and dark. Adjacent pairs pass the colorblind checks in both
 * modes; slots 2–4 sit under 3:1 on a light surface, so every chart has a
 * table view.
 */
export const PALETTE =
  "[--s1:#257de0] [--s2:#f47230] [--s3:#00b894] [--s4:#f2a600] dark:[--s1:#338ced] dark:[--s2:#e76624] dark:[--s3:#00a888] dark:[--s4:#d28e05] [--good:#0aac23] [--critical:#dc3c3d]";

/** The machine whose result is on screen: the one picked, else the first with a good result, else the first. */
export function shownState(view: CommandView, hostId: string | null): CommandState | null {
  return view.hosts.find((entry) => entry.hostId === hostId) ?? view.hosts.find((entry) => entry.output !== null) ?? view.hosts[0] ?? null;
}

/** Refresh starts the project's command and returns at once; the page reads again when it lands. */
export function useRefresh(start: (projectId: string) => Promise<unknown>, reload: () => void) {
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (projectId: string | null) => {
    if (projectId === null) return;
    setRefreshing(true);
    setError(null);
    try {
      await start(projectId);
      reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRefreshing(false);
    }
  };
  return { refreshing, error, run };
}

/**
 * The bar over a page that renders a project command: the project, the
 * machine when more than one holds the project, when the command last ran,
 * and Refresh. `unset` is what a project without this page's command says.
 */
export function CommandBar({
  view,
  state,
  now,
  unset,
  busy,
  error,
  onProject,
  onHost,
  onRefresh,
  schedule = " · runs hourly",
  children,
}: {
  view: CommandView;
  state: CommandState | null;
  now: number;
  unset: string;
  busy: boolean;
  error: string | null;
  onProject: (projectId: string) => void;
  onHost: (hostId: string) => void;
  onRefresh: () => void;
  /** How often the shown result is run again, after when it last ran; "" when only Refresh runs it. */
  schedule?: string;
  /** More pickers, after the project and machine. */
  children?: ReactNode;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {view.projects.length === 0 ? null : (
          <Listbox
            label="Project"
            icon="FolderGit2"
            value={view.projectId ?? ""}
            options={view.projects.map((project) => ({ value: project.id, label: project.name, hint: project.configured ? undefined : unset }))}
            onChange={onProject}
          />
        )}
        {view.hosts.length > 1 ? (
          <Listbox label="Machine" icon="Monitor" value={state?.hostId ?? ""} options={view.hosts.map((entry) => ({ value: entry.hostId, label: entry.hostLabel }))} onChange={onHost} />
        ) : null}
        {children}
        <span className="text-xs text-muted-foreground">
          {view.command === null ? unset : state?.ranAt == null ? "Not run yet" : `Ran ${ago(state.ranAt, now)} on ${state.hostLabel}`}
          {state?.ranAt != null ? schedule : ""}
        </span>
        <Button className="ml-auto" size="sm" disabled={view.command === null || busy} onClick={onRefresh}>
          <Icon name="RefreshCw" className={cn(busy ? "animate-spin" : null)} aria-hidden />
          {busy ? "Refreshing" : "Refresh"}
        </Button>
      </div>
      {error === null ? null : <p className="text-sm text-destructive">{error}</p>}
    </>
  );
}

/** Charts or tables: every chart has a table view. */
export function ViewToggle({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  return (
    <div className="mb-1 inline-flex rounded-md border border-border p-0.5" role="group" aria-label="Show as">
      {(["charts", "tables"] as const).map((entry) => (
        <button
          key={entry}
          type="button"
          aria-pressed={view === entry}
          onClick={() => onChange(entry)}
          className={cn("h-7 cursor-pointer rounded-sm px-2.5 text-xs", view === entry ? "bg-state-active text-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {entry === "charts" ? "Charts" : "Tables"}
        </button>
      ))}
    </div>
  );
}

/** The banner over a contract's example document, shown until the project has the command that replaces it. */
export function SampleBanner({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm">
      <Icon name="TriangleAlert" className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

/** The section's numbers: this report's own, another host's whole report, or null when no host has them. */
export function sectionMetrics(source: SectionSource, own: Metrics): Metrics | null {
  return source.kind === "own" ? own : source.kind === "host" ? source.metrics : null;
}
export function reportedBy(source: SectionSource): string | null {
  return source.kind === "host" ? `Reported by ${source.hostLabel}` : null;
}
export function windowOf(days: readonly string[]): string {
  return days.length === 0 ? "" : `${shortDay(days[0]!)} – ${shortDay(days.at(-1)!)}`;
}
export function listOf(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function Card({ title, subtitle = null, children, actions }: { title: string; subtitle?: string | null; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-baseline gap-2 text-sm font-medium">
          {title}
          {subtitle === null ? null : <span className="text-xs font-normal text-muted-foreground">{subtitle}</span>}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-xs text-muted-foreground">{label}</h2>
      <div className="mt-1 font-mono text-2xl">{value}</div>
      <div className="mt-1 truncate text-xs text-muted-foreground" title={note}>{note}</div>
    </section>
  );
}

export function Unavailable({ tall = false }: { tall?: boolean }) {
  return <p className={tall ? "py-10 text-center text-sm text-muted-foreground" : "py-6 text-center text-sm text-muted-foreground"}>Unavailable</p>;
}

export function ChartCard({
  title,
  series,
  days,
  view,
  kind,
  source = null,
  unavailable = false,
  format,
  axis,
  extra = [],
}: {
  title: string;
  series: Series[];
  days: string[];
  view: View;
  kind: "line" | "bars";
  /** "Reported by <host>" when the numbers come from another machine's report. */
  source?: string | null;
  unavailable?: boolean;
  /** How a value reads in the tooltip, the table and the label; whole counts by default. */
  format?: Format;
  axis?: Format;
  /** More columns for the table view only, each with its own format. */
  extra?: (Series & { format?: Format })[];
}) {
  const write = format ?? ((value: number) => String(value));
  const total = series.map((entry) => `${entry.label} ${write(entry.values.reduce((sum, value) => sum + value, 0))}`).join(", ");
  if (unavailable) {
    return (
      <Card title={title}>
        <Unavailable tall />
      </Card>
    );
  }
  const formats = Object.fromEntries([...series.map((entry) => [entry.key, write] as const), ...extra.flatMap((entry) => (entry.format === undefined ? [] : [[entry.key, entry.format] as const]))]);
  return (
    <Card title={title} subtitle={source} actions={view === "charts" ? <Legend series={series} /> : null}>
      {view === "tables" ? (
        <SeriesTable days={days} series={[...series, ...extra]} formats={formats} />
      ) : kind === "line" ? (
        <LineChart days={days} series={series} label={`${title}: ${total}`} format={format} axis={axis} />
      ) : (
        <StackedBars days={days} series={series} label={`${title}: ${total}`} format={format} axis={axis} />
      )}
    </Card>
  );
}
