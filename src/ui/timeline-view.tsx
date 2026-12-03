// The run page's timeline: four columns over time, one block per turn or
// verification command, and one band per long idle stretch with its reason.
// It draws at a fixed, readable scale in its own scrolling area, with the
// column headers pinned, and opens at now. Scrolling to the top loads the
// span before it in place.
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { Icon } from "./icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { COLUMNS, COLUMN_LABELS } from "../model";
import type { RunDetail } from "../contract";
import { SCROLL_SCALE, layoutTimeline, scrollShift, type IdleGap, type LaidOutBlock, type TimelineLayout } from "../timeline";
import { WAIT_REASON_LABELS } from "../waits";
import { clock, dateTime, duration, modelName, plural, zoneName } from "./format";
import { COLUMN_STYLE } from "./parts";
import { shareEqual } from "./share";

const TIME_COL_PX = 72;
/** Scrolled this close to the top, the span before loads. */
const LOAD_EARLIER_PX = 160;
/** Between two lanes of one column. */
const LANE_GAP_PX = 2;
/** A joined block's popover lists at most this many of its blocks, the latest ones. */
const MEMBERS_SHOWN = 8;

type Earlier = { available: boolean; loading: boolean; error: string | null; load: () => void };

export function TimelineView({
  detail,
  blocks,
  gaps,
  earlier,
  selectedThreadId,
  onSelectThread,
}: {
  detail: RunDetail;
  /** Every loaded span's blocks and gaps, merged. */
  blocks: readonly RunDetail["blocks"][number][];
  gaps: readonly RunDetail["gaps"][number][];
  earlier: Earlier;
  selectedThreadId: string;
  onSelectThread: (threadId: string) => void;
}) {
  const titles = useMemo(() => new Map(detail.agents.map((agent) => [agent.threadId, agent.title])), [detail.agents]);
  // A refetch moves the clock on; each block that did not move keeps its object, so its memoized mark skips the render.
  const laidOut = useRef<TimelineLayout | null>(null);
  const layout = useMemo(() => (laidOut.current = shareEqual(laidOut.current, layoutTimeline(blocks, gaps, { now: detail.now, ...SCROLL_SCALE }))), [blocks, gaps, detail.now]);
  const running = blocks.some((block) => block.end === null);
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const seen = useRef<{ rootId: string; layout: TimelineLayout } | null>(null);
  const rootId = detail.summary.rootId;

  // Opens at now, and new turns keep the view at now if it was there.
  // Otherwise the block at the top of the view stays where it was on screen
  // (see scrollShift); the browser's own scroll anchoring skips these
  // absolutely placed blocks, so the area turns it off.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const before = seen.current;
    seen.current = { rootId, layout };
    if (before === null || before.rootId !== rootId || atBottom.current) {
      element.scrollTop = element.scrollHeight;
      return;
    }
    if (before.layout === layout || canvas.current === null) return;
    const offset = canvas.current.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    const shift = scrollShift(before.layout, layout, element.scrollTop - offset);
    if (shift !== 0) element.scrollTop += shift;
  }, [layout, rootId]);

  const onScroll = () => {
    const element = scroller.current;
    if (element === null) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    if (element.scrollTop < LOAD_EARLIER_PX && earlier.available && !earlier.loading && earlier.error === null) earlier.load();
  };

  if (blocks.length === 0) {
    return <div className="px-2 py-12 text-center text-sm text-muted-foreground">No turns recorded for this run yet.</div>;
  }
  return (
    <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto text-xs [overflow-anchor:none]" data-timeline="scroll">
      <div className="sticky top-0 z-10 grid border-b border-border bg-background" style={{ gridTemplateColumns: `${TIME_COL_PX}px repeat(4, minmax(0, 1fr))` }}>
        <div className="flex min-h-9 items-center justify-end pr-2 text-muted-foreground">{zoneName()}</div>
        {COLUMNS.map((column) => (
          <div key={column} className={cn("flex min-h-9 min-w-0 items-center justify-center gap-1 border-l border-border px-1 py-1", COLUMN_STYLE[column].text)} title={COLUMN_LABELS[column]}>
            <Icon name={COLUMN_STYLE[column].icon} className="size-4 shrink-0" aria-hidden />
            <span className="hidden text-center leading-tight xl:inline">{COLUMN_LABELS[column]}</span>
          </div>
        ))}
      </div>
      <div className="flex h-9 items-center justify-center text-muted-foreground" data-timeline-top="">
        {earlier.loading ? (
          <span className="inline-flex items-center gap-1.5">
            <Icon name="LoaderCircle" className="size-3.5 animate-spin" aria-hidden />
            Loading the span before
          </span>
        ) : earlier.error !== null ? (
          <button type="button" className="cursor-pointer hover:text-foreground hover:underline" onClick={earlier.load}>
            The span before could not load. Try again
          </button>
        ) : earlier.available ? (
          <button type="button" className="cursor-pointer hover:text-foreground hover:underline" onClick={earlier.load}>
            Load the span before
          </button>
        ) : (
          <span>Start of the run</span>
        )}
      </div>
      <div ref={canvas} className="relative" style={{ height: layout.height + 16 }}>
        <div className="absolute inset-y-0 grid w-full" style={{ gridTemplateColumns: `${TIME_COL_PX}px repeat(4, minmax(0, 1fr))` }} aria-hidden>
          <div />
          {COLUMNS.map((column) => (
            <div key={column} className="border-l border-border/60" />
          ))}
        </div>
        {layout.ticks.map((tick) => (
          <div key={tick.at} className="absolute whitespace-nowrap text-right font-mono text-muted-foreground" style={{ top: tick.top, width: TIME_COL_PX - 8, transform: "translateY(-2px)" }}>
            {clock(tick.at)}
          </div>
        ))}
        {layout.rows.map((row) => (row.kind === "gap" ? <GapBand key={`gap-${row.gap.start}`} gap={row.gap} top={row.top} height={row.height} /> : null))}
        <div className="absolute inset-y-0 right-0" style={{ left: TIME_COL_PX }}>
          {layout.blocks.map((block) => (
            <BlockMark key={block.id} block={block} selected={block.threadId === selectedThreadId} threadTitle={titles.get(block.threadId) ?? block.threadId} onSelectThread={onSelectThread} />
          ))}
          {running ? <div className="absolute inset-x-0 border-t border-dashed border-sky-500" style={{ top: layout.height }} aria-label="Now" /> : null}
        </div>
      </div>
    </div>
  );
}

const GapBand = memo(function GapBand({ gap, top, height }: { gap: IdleGap; top: number; height: number }) {
  const label = `${gap.open ? "Idle for" : "Idle"} ${duration(gap.end - gap.start)}${gap.reason === null ? "" : ` · ${WAIT_REASON_LABELS[gap.reason]}`}`;
  const peter = gap.reason === "question" || gap.reason === "gate" || gap.reason === "decision";
  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "absolute inset-x-0 flex cursor-pointer items-center justify-center border-y border-dashed border-border bg-muted/60 px-3 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          peter ? "text-amber-700 dark:text-amber-300" : null,
        )}
        style={{ top, height }}
      >
        <span className="truncate">{label}</span>
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-1.5">
        <div className="font-medium">{gap.reason === null ? "No reason recorded" : WAIT_REASON_LABELS[gap.reason]}</div>
        {gap.detail === null ? null : <div className="line-clamp-4 text-muted-foreground">{gap.detail}</div>}
        <div className="font-mono text-xs text-muted-foreground">
          {dateTime(gap.start)} – {gap.open ? "now" : dateTime(gap.end)}
        </div>
        {gap.reason === null ? <div className="text-xs text-muted-foreground">No question, gate, decision, usage limit, lease or merge queue covered most of this stretch.</div> : null}
      </PopoverContent>
    </Popover>
  );
});

const BlockMark = memo(function BlockMark({ block, selected, threadTitle, onSelectThread }: { block: LaidOutBlock; selected: boolean; threadTitle: string; onSelectThread: (threadId: string) => void }) {
  const column = COLUMNS.indexOf(block.column);
  const style = COLUMN_STYLE[block.column];
  // A column keeps 4 px either side; its lanes share the rest, LANE_GAP_PX apart.
  const lane = `((25% - 8px - ${(block.lanes - 1) * LANE_GAP_PX}px) / ${block.lanes})`;
  const leasePx = block.leaseWaitMs !== null && block.end !== null && block.end > block.start ? (block.leaseWaitMs / (block.end - block.start)) * block.height : 0;
  const count = block.members.length;
  const name = count > 1 ? plural(count, "turn") : block.kind === "verification" ? `Verification: ${block.title}` : block.title;
  const sameDetail = block.members.every((member) => member.detail === block.detail);
  return (
    <Popover>
      <PopoverTrigger
        data-block={block.id}
        data-members={count}
        aria-label={`${name}, ${threadTitle}`}
        className={cn(
          "absolute cursor-pointer overflow-hidden rounded-[3px] border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          selected ? style.strong : style.block,
          block.kind === "verification" ? "border-dashed" : null,
          block.tone === "failed" ? "border-destructive bg-destructive/20" : null,
          block.tone === "running" ? "animate-pulse" : null,
        )}
        style={{ top: block.top, height: block.height, left: `calc(${column * 25}% + 4px + ${block.lane} * (${lane} + ${LANE_GAP_PX}px))`, width: `calc(${lane})` }}
      >
        {leasePx > 2 ? <span className="absolute inset-x-0 top-0 border-b border-dashed border-foreground/30 bg-foreground/10" style={{ height: Math.min(leasePx, block.height) }} title="Waiting on a lease" aria-hidden /> : null}
        {block.kind === "verification" && block.height >= 16 ? (
          <Icon name={block.tone === "failed" ? "X" : block.tone === "running" ? "LoaderCircle" : "Check"} className={cn("absolute bottom-0.5 left-1/2 size-3 -translate-x-1/2", block.tone === "failed" ? "text-destructive" : style.text)} aria-hidden />
        ) : null}
      </PopoverTrigger>
      <PopoverContent side="left" align="start" className="w-80 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-medium">{name}</div>
            <div className="truncate text-xs text-muted-foreground">{threadTitle}</div>
          </div>
          {selected ? null : (
            <button type="button" className="shrink-0 cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => onSelectThread(block.threadId)}>
              Show thread
            </button>
          )}
        </div>
        <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
          <dt className="text-muted-foreground">{block.kind === "verification" ? "Script" : "Model"}</dt>
          <dd className="truncate font-mono">{block.kind === "verification" ? block.detail || "–" : sameDetail ? turnModel(block.detail) : "Several"}</dd>
          <dt className="text-muted-foreground">Ran</dt>
          <dd className="font-mono">
            {clock(block.start)} – {block.end === null ? "now" : clock(block.end)}
          </dd>
          <dt className="text-muted-foreground">Took</dt>
          <dd className="font-mono">{block.end === null ? `${duration(Date.now() - block.start)} so far` : duration(block.end - block.start)}</dd>
          <dt className="text-muted-foreground">{count > 1 ? "Worst outcome" : "Outcome"}</dt>
          <dd className={cn(block.tone === "failed" ? "text-destructive" : null)}>{TONE_LABEL[block.tone]}</dd>
          {block.leaseWaitMs === null ? null : (
            <>
              <dt className="text-muted-foreground">Lease wait</dt>
              <dd className="font-mono">{duration(block.leaseWaitMs)}</dd>
            </>
          )}
        </dl>
        {count > 1 ? (
          <ol className="space-y-0.5 border-t border-border pt-2 text-xs">
            {count > MEMBERS_SHOWN ? <li className="text-muted-foreground">{plural(count - MEMBERS_SHOWN, "earlier one")} before these</li> : null}
            {block.members.slice(-MEMBERS_SHOWN).map((member) => (
              <li key={member.id} className="grid grid-cols-[64px_minmax(0,1fr)_auto] gap-x-2">
                <span className="font-mono text-muted-foreground">{clock(member.start)}</span>
                <span className="truncate">{member.title}</span>
                <span className={cn("text-muted-foreground", member.tone === "failed" ? "text-destructive" : null)}>{member.end === null ? "Running" : duration(member.end - member.start)}</span>
              </li>
            ))}
          </ol>
        ) : null}
      </PopoverContent>
    </Popover>
  );
});

/** "claude-opus-5-5 · xhigh" → "Opus 5.5 · xhigh". */
function turnModel(detail: string): string {
  if (detail === "") return "Unknown";
  const [model, ...rest] = detail.split(" · ");
  return [modelName(model ?? null), ...rest].join(" · ");
}

const TONE_LABEL: Record<LaidOutBlock["tone"], string> = { done: "Done", failed: "Failed", interrupted: "Cut off", running: "Running" };
