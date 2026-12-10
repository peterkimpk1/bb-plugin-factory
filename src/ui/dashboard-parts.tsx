// The pieces both dashboard tabs are built from: cards, stat tiles, a chart
// card with its table view, and the words for where a section came from.
import type { ReactNode } from "react";
import type { Metrics, SectionSource } from "../metrics";
import { LineChart, Legend, SeriesTable, StackedBars, type Format, type Series } from "./charts";
import { shortDay } from "./format";

export type View = "charts" | "tables";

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
