// One run as a row: its status, its title, and one muted line with its state,
// how long and who started it (NM-3477). Why it stands there is the row's
// tooltip and the run page's Why; its machine, models, branch, task key, pull
// request and coordinator are on the run page. The Runs list and the
// check-ins draw runs this way; a check-in's note leads the line.
import { memo } from "react";
import { cn } from "@/lib/utils";
import type { RunSummary } from "../contract";
import { coordinatorLine, slimLine, statusLine } from "./glance";
import { Icon } from "./icon";
import { StatusGlyph } from "./parts";

// The list holds every run, a few hundred rows of which a screen shows a
// dozen: rows out of view skip layout and paint until they near it. Each
// keeps its last laid-out height once seen; the size here is a first guess.
export const OFFSCREEN_ROW = "[content-visibility:auto] [contain-intrinsic-size:auto_56px]";

const ROW = cn(
  "relative grid w-full grid-cols-[16px_minmax(0,1fr)] items-center gap-x-3 px-3 py-2.5 hover:bg-state-hover has-[button:focus-visible]:bg-state-hover",
  OFFSCREEN_ROW,
);
const STRETCH = "min-w-0 cursor-pointer text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none";

export const RunRow = memo(function RunRow({
  run,
  now,
  note = null,
  onOpen,
}: {
  run: RunSummary;
  now: number;
  /** What a check-in says about the run, ahead of its line: "No event for 2d", "Merged 1 h ago". */
  note?: string | null;
  onOpen: (rootId: string) => void;
}) {
  const line = [note, slimLine(run, now)].filter(Boolean).join(" · ");
  const why = statusLine(run, now);
  return (
    <li className={ROW}>
      <StatusGlyph status={run.status} />
      <button type="button" onClick={() => onOpen(run.rootId)} title={why ?? undefined} className={STRETCH}>
        <span className="block truncate text-sm font-medium">{run.title}</span>
        <span className={cn("block truncate text-xs", run.status === "waiting" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{line}</span>
      </button>
    </li>
  );
});

/**
 * A standing coordinator, such as the merge queue thread, as a row in Runs:
 * what its work items need, in the same two lines. It is not a run, so the
 * counts and filters never see it; its work items are rows of their own.
 */
export const CoordinatorRow = memo(function CoordinatorRow({
  coordinator,
  items,
  onOpen,
}: {
  coordinator: RunSummary;
  items: readonly Pick<RunSummary, "status">[];
  onOpen: (rootId: string) => void;
}) {
  const waiting = items.some((item) => item.status === "waiting");
  return (
    <li className={ROW}>
      <Icon name="Layers" className="size-4 text-muted-foreground" aria-label="Standing coordinator" />
      <button type="button" onClick={() => onOpen(coordinator.rootId)} className={STRETCH}>
        <span className="block truncate text-sm font-medium">{coordinator.title}</span>
        <span className={cn("block truncate text-xs", waiting ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
          Standing coordinator · {coordinatorLine(items, coordinator.workItems ?? items.length)}
        </span>
      </button>
    </li>
  );
});
