// Small SVG charts for the dashboard: lines over days, stacked bars over
// days, and a bar list for a breakdown. Thin marks, a recessive grid, one y
// axis, a legend for two or more series, and a crosshair that follows the
// pointer (no click focus). `format` writes a value, such as dollars, in the
// axis, tooltip and table; whole counts are the default.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { shortDay } from "./format";

export type Series = { key: string; label: string; color: string; values: number[] };
export type Format = (value: number) => string;
const plain: Format = (value) => String(value);

const HEIGHT = 180;
const PAD = { top: 12, right: 12, bottom: 24, left: 36 };

function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** A round axis top. */
function niceMax(value: number): number {
  if (value <= 0) return 4;
  const step = 10 ** Math.floor(Math.log10(value));
  for (const multiple of [1, 2, 2.5, 5, 10]) if (multiple * step >= value) return multiple * step;
  return 10 * step;
}

export function Legend({ series }: { series: Pick<Series, "key" | "label" | "color">[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {series.map((entry) => (
        <li key={entry.key} className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm" style={{ background: entry.color }} aria-hidden />
          {entry.label}
        </li>
      ))}
    </ul>
  );
}

type Frame = { days: string[]; width: number; max: number; x: (index: number) => number; y: (value: number) => number; band: number };

function ChartFrame({ days, max, children, tooltip, label, axis }: { days: string[]; max: number; children: (frame: Frame) => ReactNode; tooltip: (index: number) => ReactNode; label: string; axis?: Format }) {
  const [ref, width] = useWidth();
  const [pin, setPin] = useState<number | null>(null);
  const top = niceMax(max);
  const plotWidth = Math.max(0, width - PAD.left - PAD.right);
  const band = days.length === 0 ? 0 : plotWidth / days.length;
  const frame: Frame = {
    days,
    width,
    max: top,
    band,
    x: (index) => PAD.left + band * index + band / 2,
    y: (value) => PAD.top + (HEIGHT - PAD.top - PAD.bottom) * (1 - value / top),
  };
  const pick = (clientX: number, element: Element) => {
    const left = element.getBoundingClientRect().left;
    const index = Math.floor((clientX - left - PAD.left) / band);
    setPin(index >= 0 && index < days.length ? index : null);
  };
  // Whole-number steps where the top allows: 50 splits in fifths, 40 in quarters.
  const parts = top % 4 === 0 ? 4 : top % 5 === 0 ? 5 : 4;
  const ticks = Array.from({ length: parts + 1 }, (_, step) => (top * step) / parts);
  const labelEvery = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(plotWidth / 56))));
  return (
    <div ref={ref} className="relative select-none">
      {width === 0 ? <div style={{ height: HEIGHT }} /> : (
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={label}
          className="touch-none overflow-visible"
          onPointerDown={(event) => {
            event.preventDefault(); // a press picks a day without leaving a focus ring
            pick(event.clientX, event.currentTarget);
          }}
          onPointerMove={(event) => pick(event.clientX, event.currentTarget)}
          onPointerLeave={() => setPin(null)}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={PAD.left} x2={width - PAD.right} y1={frame.y(tick)} y2={frame.y(tick)} className="stroke-border" strokeWidth={1} />
              <text x={PAD.left - 6} y={frame.y(tick)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs">
                {axis !== undefined ? axis(tick) : Number.isInteger(tick) ? tick : tick.toFixed(1)}
              </text>
            </g>
          ))}
          {days.map((day, index) =>
            index % labelEvery === 0 || index === days.length - 1 ? (
              <text key={day} x={frame.x(index)} y={HEIGHT - 6} textAnchor="middle" className="fill-muted-foreground text-xs">
                {shortDay(day)}
              </text>
            ) : null,
          )}
          {children(frame)}
          {pin === null ? null : <line x1={frame.x(pin)} x2={frame.x(pin)} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="stroke-foreground/40" strokeWidth={1} pointerEvents="none" />}
        </svg>
      )}
      {pin === null || width === 0 ? null : (
        <div
          className="pointer-events-none absolute z-10 min-w-36 rounded-md border border-border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md"
          style={{ top: PAD.top, left: frame.x(pin) > width / 2 ? frame.x(pin) - 12 : frame.x(pin) + 12, transform: frame.x(pin) > width / 2 ? "translateX(-100%)" : undefined }}
        >
          <div className="mb-1 font-medium">{shortDay(days[pin]!)}</div>
          {tooltip(pin)}
        </div>
      )}
    </div>
  );
}

function TooltipRows({ series, index, format = plain }: { series: Series[]; index: number; format?: Format }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-0.5">
      {series.map((entry) => (
        <div key={entry.key} className="contents">
          <span className="inline-block size-2 rounded-sm" style={{ background: entry.color }} aria-hidden />
          <dt className="text-muted-foreground">{entry.label}</dt>
          <dd className="text-right font-mono">{format(entry.values[index] ?? 0)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LineChart({ days, series, label, format, axis }: { days: string[]; series: Series[]; label: string; format?: Format; axis?: Format }) {
  const max = Math.max(0, ...series.flatMap((entry) => entry.values));
  return (
    <ChartFrame days={days} max={max} label={label} axis={axis} tooltip={(index) => <TooltipRows series={series} index={index} format={format} />}>
      {(frame) =>
        series.map((entry) => {
          const points = entry.values.map((value, index) => `${frame.x(index)},${frame.y(value)}`).join(" ");
          const last = entry.values.length - 1;
          return (
            <g key={entry.key}>
              <polyline points={points} fill="none" stroke={entry.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {last < 0 ? null : <circle cx={frame.x(last)} cy={frame.y(entry.values[last]!)} r={4} fill={entry.color} className="stroke-background" strokeWidth={2} />}
            </g>
          );
        })
      }
    </ChartFrame>
  );
}

export function StackedBars({ days, series, label, format = plain, axis }: { days: string[]; series: Series[]; label: string; format?: Format; axis?: Format }) {
  const totals = days.map((_, index) => series.reduce((sum, entry) => sum + (entry.values[index] ?? 0), 0));
  const max = Math.max(0, ...totals);
  return (
    <ChartFrame
      days={days}
      max={max}
      label={label}
      axis={axis}
      tooltip={(index) => (
        <>
          <TooltipRows series={series} index={index} format={format} />
          {series.length > 1 ? <div className="mt-1 flex justify-between border-t border-border pt-1"><span className="text-muted-foreground">Total</span><span className="font-mono">{format(totals[index] ?? 0)}</span></div> : null}
        </>
      )}
    >
      {(frame) => {
        const barWidth = Math.max(4, Math.min(28, frame.band * 0.6));
        return days.map((day, index) => {
          let base = 0;
          return (
            <g key={day}>
              {series.map((entry) => {
                const value = entry.values[index] ?? 0;
                if (value <= 0) return null;
                const y0 = frame.y(base);
                const y1 = frame.y(base + value);
                base += value;
                const top = base === totals[index];
                // A 2px surface gap between stacked segments; only the top end is rounded.
                const height = Math.max(1, y0 - y1 - 2);
                return (
                  <rect
                    key={entry.key}
                    x={frame.x(index) - barWidth / 2}
                    y={y1}
                    width={barWidth}
                    height={height}
                    rx={top ? Math.min(4, height / 2) : 0}
                    fill={entry.color}
                  />
                );
              })}
            </g>
          );
        });
      }}
    </ChartFrame>
  );
}

/** The same numbers as a table: the chart's text alternative and the relief for low-contrast hues. */
export function SeriesTable({ days, series, className, formats }: { days: string[]; series: Series[]; className?: string; formats?: Record<string, Format> }) {
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-1 pr-3 text-left font-normal">Day</th>
            {series.map((entry) => (
              <th key={entry.key} className="px-2 py-1 text-right font-normal">{entry.label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono">
          {days.map((day, index) => (
            <tr key={day} className="border-t border-border">
              <td className="py-1 pr-3 font-sans">{shortDay(day)}</td>
              {series.map((entry) => (
                <td key={entry.key} className="px-2 py-1 text-right">{(formats?.[entry.key] ?? plain)(entry.values[index] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type BarRow = { key: string; label: string; value: number; detail?: string; muted?: boolean };

/**
 * One bar per row, longest first as given, each labelled with its value. A
 * breakdown's chart; every bar has its value in text, so no hue carries
 * meaning on its own.
 */
export function BarList({ rows, format, color = "var(--s1)", label }: { rows: BarRow[]; format: Format; color?: string; label: string }) {
  const max = Math.max(0, ...rows.map((row) => row.value));
  return (
    <ul className="space-y-2" aria-label={label}>
      {rows.map((row) => (
        <li key={row.key} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_8rem] items-center gap-x-3 text-xs">
          <span className={cn("truncate", row.muted ? "text-muted-foreground" : null)} title={row.label}>
            {row.label}
          </span>
          <span className="h-2.5 rounded-sm bg-muted" aria-hidden>
            <span
              className={cn("block h-full rounded-sm", row.muted ? "bg-muted-foreground/50" : null)}
              style={{ width: `${max > 0 ? (row.value / max) * 100 : 0}%`, background: row.muted ? undefined : color }}
            />
          </span>
          <span className="text-right font-mono">
            {format(row.value)}
            {row.detail === undefined ? null : <span className="ml-1.5 text-muted-foreground">{row.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
