// A row of the Runs list (NM-3873): its status, its title, where it came from
// and when it last moved. How it stands and who started it are the row's
// tooltip and the run page's Why. A check-in's note, and a coordinator's
// work items, are a muted second line.
import { memo, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { RunSummary } from "../contract";
import { runSource, type FeedRow } from "./feed";
import { ago } from "./format";
import { coordinatorLine, slimLine, statusLine } from "./glance";
import { Icon } from "./icon";
import { StatusGlyph } from "./parts";

// The list holds every run, a few hundred rows of which a screen shows a
// dozen: rows out of view skip layout and paint until they near it. Each
// keeps its last laid-out height once seen; the size here is a first guess.
export const OFFSCREEN_ROW = "[content-visibility:auto] [contain-intrinsic-size:auto_44px]";

const ROW = cn(
  "relative grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5 hover:bg-state-hover has-[button:focus-visible]:bg-state-hover",
  OFFSCREEN_ROW,
);
const STRETCH = "min-w-0 cursor-pointer text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none";

function Row({
  glyph,
  title,
  note = null,
  attention = false,
  source,
  at,
  now,
  tooltip,
  onClick,
}: {
  glyph: ReactNode;
  title: string;
  note?: string | null;
  attention?: boolean;
  source: string;
  at: number;
  now: number;
  tooltip?: string;
  onClick: () => void;
}) {
  return (
    <li className={ROW}>
      {glyph}
      <button type="button" onClick={onClick} title={tooltip} className={STRETCH}>
        <span className="block truncate text-sm font-medium">{title}</span>
        {note === null ? null : <span className={cn("block truncate text-xs", attention ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{note}</span>}
      </button>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="hidden max-w-44 truncate rounded-md border border-border px-1.5 py-0.5 sm:inline">{source}</span>
        <span className="w-16 whitespace-nowrap text-right tabular-nums">{ago(at, now)}</span>
      </span>
    </li>
  );
}

/** How a run stands and who started it, then why: the row's tooltip. */
function runTooltip(run: RunSummary, now: number): string {
  return [slimLine(run, now), statusLine(run, now)].filter(Boolean).join("\n");
}

export const RunRow = memo(function RunRow({
  run,
  now,
  note = null,
  onOpen,
}: {
  run: RunSummary;
  now: number;
  /** What a check-in says about the run: "No event for 2d", "Merged 1 h ago". */
  note?: string | null;
  onOpen: (rootId: string) => void;
}) {
  return (
    <Row
      glyph={<StatusGlyph status={run.status} />}
      title={run.title}
      note={note}
      attention={run.status === "waiting"}
      source={runSource(run)}
      at={run.lastEventAt}
      now={now}
      tooltip={runTooltip(run, now)}
      onClick={() => onOpen(run.rootId)}
    />
  );
});

/** Any row of the list: a run, the live coordinator, or a contributor's pull request, issue or Discord request. */
export const FeedRowView = memo(function FeedRowView({ row, now, onOpen }: { row: FeedRow; now: number; onOpen: (row: FeedRow) => void }) {
  const open = () => onOpen(row);
  const shared = { title: row.title, source: row.source, at: row.at, now, onClick: open };
  switch (row.kind) {
    case "run":
      return <RunRow run={row.run} now={now} onOpen={open} />;
    case "coordinator":
      return (
        <Row
          {...shared}
          glyph={<Icon name="Layers" className="size-4 text-muted-foreground" aria-label="Live coordinator" />}
          note={`Live coordinator · ${coordinatorLine(row.items, row.coordinator.workItems ?? row.items.length)}`}
          attention={row.items.some((item) => item.status === "waiting")}
        />
      );
    case "pr":
      return (
        <Row
          {...shared}
          glyph={<StatusGlyph status={row.status ?? "running"} />}
          title={`${row.pr.title} #${row.pr.number}`}
          tooltip={`${row.pr.repo}#${row.pr.number} · ${row.pr.state} · checks ${row.pr.checks} · by ${row.person.name}`}
        />
      );
    case "issue":
      return (
        <Row
          {...shared}
          glyph={<Icon name="CircleDot" className={cn("size-4", row.issue.state === "open" ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")} aria-label={row.issue.state === "open" ? "Open issue" : "Closed issue"} />}
          title={`${row.issue.title} #${row.issue.number}`}
          tooltip={`${row.issue.repo}#${row.issue.number} · ${row.issue.state} issue · by ${row.person.name}`}
        />
      );
    case "request":
      return <Row {...shared} glyph={<StatusGlyph status={row.status ?? "running"} />} tooltip={`Discord request · ${row.request.state} · from ${row.person.name}`} />;
  }
});
