// One run as a row: its status, title and task key, then why it stands where
// it does, its pull request, where it runs, who started it and when. The Runs
// list, a coordinator's work items and the check-ins all draw runs this way.
import { memo } from "react";
import { cn } from "@/lib/utils";
import type { RunSummary } from "../contract";
import { ago, dateTime } from "./format";
import { seatLine, statusLine } from "./glance";
import { Chip, PrChip, StarterTile, StatusGlyph } from "./parts";

// The list holds every run, a few hundred rows of which a screen shows a
// dozen: rows out of view skip layout and paint until they near it. Each
// keeps its last laid-out height once seen; the size here is a first guess.
export const OFFSCREEN_ROW = "[content-visibility:auto] [contain-intrinsic-size:auto_60px]";

export const RunRow = memo(function RunRow({
  run,
  now,
  nested = false,
  note = null,
  onOpen: openRun,
}: {
  run: RunSummary;
  now: number;
  nested?: boolean;
  /** What a check-in says about the run, ahead of its status line: "No event for 2d", "Merged 1 h ago". */
  note?: string | null;
  onOpen: (rootId: string) => void;
}) {
  const onOpen = () => openRun(run.rootId);
  const where = [run.projectName, run.hostLabel].filter((part): part is string => part !== null).join(" · ");
  // In a coordinator's group the coordinator is the heading; in the Runs list a work item names it.
  const second = [note, statusLine(run, now), seatLine(run), nested || run.partOf === null ? null : `via ${run.partOf.title}`].filter(Boolean).join(" · ");
  // The whole row opens the run: its button stretches over the row. The pull
  // request is a link of its own, never inside the button; the cluster it sits
  // in rises above the button so its tooltips show, and opens the run too.
  return (
    <li
      className={cn(
        "relative grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 py-2.5 pr-3 hover:bg-state-hover has-[button:focus-visible]:bg-state-hover",
        nested ? "pl-10" : cn("pl-3", OFFSCREEN_ROW),
      )}
    >
      <StatusGlyph status={run.status} />
      <button type="button" onClick={onOpen} className="min-w-0 cursor-pointer text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-sm font-medium">{run.title}</span>
          {run.taskKey === null || run.title.includes(run.taskKey) ? null : <span className="shrink-0 font-mono text-xs text-muted-foreground">{run.taskKey}</span>}
        </span>
        <span className={cn("block truncate text-xs", run.status === "waiting" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{second}</span>
      </button>
      <span className="relative z-10 flex cursor-pointer items-center gap-2" onClick={onOpen}>
        {run.pr === null ? null : (
          <span className="hidden sm:inline-flex" onClick={(event) => event.stopPropagation()}>
            <PrChip pr={run.pr} onPlainClick={onOpen} />
          </span>
        )}
        {where === "" || nested ? null : (
          <Chip icon="Monitor" title={`Runs in ${where}`} className="hidden md:inline-flex">
            {where}
          </Chip>
        )}
        {nested ? null : <StarterTile starter={run.starter} />}
        <span className="w-20 text-right text-xs text-muted-foreground" title={`Started ${dateTime(run.startedAt)}`}>
          {ago(run.startedAt, now)}
        </span>
      </span>
    </li>
  );
});
