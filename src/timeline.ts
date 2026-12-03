// The run page's timeline: blocks in four columns over time, with long idle
// stretches collapsed into one band each. Pure layout; the page only draws it.
import { columnFor, type SeatFacts } from "./columns";
import { reasonFor } from "./waits";
import type { Column, Turn, VerificationRow, WaitReason, WaitSignal } from "./model";

export type BlockTone = "done" | "failed" | "interrupted" | "running";

export type Block = {
  id: string;
  threadId: string;
  column: Column;
  kind: "turn" | "verification";
  start: number;
  /** Null while it runs. */
  end: number | null;
  tone: BlockTone;
  /** Turn: who asked for it. Verification: the requirement. */
  title: string;
  /** Turn: model and reasoning. Verification: the script. */
  detail: string;
  leaseWaitMs: number | null;
};

export type IdleGap = {
  start: number;
  end: number;
  /** True when the run is still idle at `end` (now). */
  open: boolean;
  reason: WaitReason | null;
  detail: string | null;
};

/** The Trail step a thread was on at a moment: the last one started by then. */
export function stepAt(steps: readonly { title: string; startedAt: number | null }[], at: number): string | null {
  let current: string | null = null;
  let currentStart = -Infinity;
  for (const step of steps) {
    if (step.startedAt !== null && step.startedAt <= at && step.startedAt >= currentStart) {
      current = step.title;
      currentStart = step.startedAt;
    }
  }
  return current;
}

const REQUESTER_TITLES: Record<Turn["requester"], string> = {
  peter: "Turn from Peter",
  agent: "Turn from an agent",
  system: "Turn from BB",
  automation: "Turn from an automation",
  notification: "Turn from a task comment",
};

export function turnBlock(turn: Turn, seat: Omit<SeatFacts, "trailStep">, steps: readonly { title: string; startedAt: number | null }[]): Block {
  const column = columnFor({ ...seat, trailStep: stepAt(steps, turn.startedAt) });
  const tone: BlockTone = turn.outcome === "running" ? "running" : turn.outcome === "completed" ? "done" : turn.outcome;
  return {
    id: `${turn.threadId}:${turn.startSeq}`,
    threadId: turn.threadId,
    column,
    kind: "turn",
    start: turn.startedAt,
    end: turn.endedAt,
    tone,
    title: REQUESTER_TITLES[turn.requester],
    detail: [turn.model, turn.reasoning].filter((part) => part !== null && part !== "").join(" · "),
    leaseWaitMs: null,
  };
}

export function verificationBlock(row: VerificationRow, threadId: string): Block {
  const tone: BlockTone = row.finishedAt === null ? "running" : row.status === "passed" ? "done" : "failed";
  return {
    id: `verify:${row.sessionId}:${row.commandId}`,
    threadId,
    column: "qualify",
    kind: "verification",
    start: row.startedAt,
    end: row.finishedAt,
    tone,
    title: row.requirement,
    detail: row.script,
    leaseWaitMs: row.leaseWaitMs,
  };
}

/**
 * Idle stretches of at least `minGapMs` between blocks, and after the last one
 * when `trailing` is set and the run is idle now. Each takes its reason.
 */
export function idleGaps(
  blocks: readonly { start: number; end: number | null }[],
  signals: readonly WaitSignal[],
  options: { minGapMs: number; now: number; trailing: boolean },
): IdleGap[] {
  const spans = blocks
    .map((block) => ({ start: block.start, end: block.end ?? options.now }))
    .sort((left, right) => left.start - right.start);
  const gaps: IdleGap[] = [];
  let busyUntil: number | null = null;
  for (const span of spans) {
    if (busyUntil !== null && span.start - busyUntil >= options.minGapMs) {
      gaps.push(gap(busyUntil, span.start, false));
    }
    busyUntil = busyUntil === null ? span.end : Math.max(busyUntil, span.end);
  }
  if (options.trailing && busyUntil !== null && options.now - busyUntil >= options.minGapMs) {
    gaps.push(gap(busyUntil, options.now, true));
  }
  return gaps;

  function gap(start: number, end: number, open: boolean): IdleGap {
    const signal = reasonFor(start, end, signals, options.now);
    return { start, end, open, reason: signal?.reason ?? null, detail: signal?.detail ?? null };
  }
}

export type LaidOutBlock = Block & {
  top: number;
  height: number;
  lane: number;
  lanes: number;
  /** The blocks drawn as this one: usually itself, or one thread's back-to-back run (see `joinBackToBack`). */
  members: Block[];
};
export type TimelineRow =
  | { kind: "active"; top: number; height: number; start: number; end: number }
  | { kind: "gap"; top: number; height: number; gap: IdleGap };
export type TimelineLayout = {
  height: number;
  rows: TimelineRow[];
  blocks: LaidOutBlock[];
  ticks: { top: number; at: number }[];
};

export type LayoutOptions = {
  now: number;
  /** Pixels per minute of active time. */
  pxPerMinute: number;
  gapPx: number;
  minBlockPx: number;
  /** Least pixels between two time labels. */
  tickSpacingPx: number;
};

/**
 * The run page's scrolling timeline: a fixed time scale where a block is
 * readable, a floor on block height, and quiet gaps still collapsed. The
 * timeline scrolls; it never squeezes a long span into the pane.
 */
export const SCROLL_SCALE = { pxPerMinute: 2, minBlockPx: 14, gapPx: 32, tickSpacingPx: 44 } as const;

/**
 * Spans loaded one after another (the latest first, then each earlier one)
 * as one timeline: every block and gap once, the later span's copy winning.
 */
export function mergeSpans<B extends { id: string }, G extends { start: number }>(spans: readonly { blocks: readonly B[]; gaps: readonly G[] }[]): { blocks: readonly B[]; gaps: readonly G[] } {
  // One span is its own merge: its lists as they are, so a memoized view keeps them.
  const only = spans.length === 1 ? spans[0]! : null;
  if (only !== null && only.gaps.every((gap, index) => index === 0 || only.gaps[index - 1]!.start <= gap.start)) return { blocks: only.blocks, gaps: only.gaps };
  const blocks = new Map<string, B>();
  const gaps = new Map<number, G>();
  for (const span of spans) {
    for (const block of span.blocks) if (!blocks.has(block.id)) blocks.set(block.id, block);
    for (const gap of span.gaps) if (!gaps.has(gap.start)) gaps.set(gap.start, gap);
  }
  return { blocks: [...blocks.values()], gaps: [...gaps.values()].sort((left, right) => left.start - right.start) };
}

const TONE_WEIGHT: Record<BlockTone, number> = { done: 0, interrupted: 1, running: 2, failed: 3 };

/**
 * One thread's turns in one column draw as one block listing them when the
 * floor height would make them overlap: the next turn starts before the last
 * one's drawn bottom. Never across a collapsed gap.
 * A run of quick turns reads as one stretch of work, where it would otherwise
 * be a fan of slivers, one lane each. The joined block shows its worst
 * outcome. Verification runs stay apart: each one's pass or fail is the point.
 */
function joinBackToBack(blocks: readonly Block[], gaps: readonly IdleGap[], floorMs: number, now: number): (Block & { members: Block[] })[] {
  const joined: (Block & { members: Block[] })[] = [];
  const latest = new Map<string, Block & { members: Block[] }>();
  for (const block of [...blocks].sort((left, right) => left.start - right.start)) {
    const key = `${block.threadId} ${block.column}`;
    const previous = block.kind === "turn" ? latest.get(key) : undefined;
    if (previous !== undefined) {
      const previousEnd = previous.end ?? now;
      const drawnBottom = Math.max(previousEnd, previous.members.at(-1)!.start + floorMs);
      if (block.start < drawnBottom && !gaps.some((gap) => gap.start >= previousEnd && gap.start < block.start)) {
        previous.members.push(block);
        previous.end = previous.end === null || block.end === null ? null : Math.max(previous.end, block.end);
        if (TONE_WEIGHT[block.tone] > TONE_WEIGHT[previous.tone]) previous.tone = block.tone;
        previous.leaseWaitMs = null;
        continue;
      }
    }
    const next = { ...block, members: [block] };
    if (block.kind === "turn") latest.set(key, next);
    joined.push(next);
  }
  return joined;
}

const TICK_STEPS_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 720, 1440];

/**
 * How far the timeline's scroll moves when its layout changes under a reader
 * who is not at now: by however far the block at the top of their view moved.
 * An earlier span loading above, or the oldest block leaving a span that
 * moved on, then leaves what they are reading where it was. `viewTop` is the
 * top of the view in layout pixels. 0 when no block in view is in both.
 */
export function scrollShift(previous: TimelineLayout, next: TimelineLayout, viewTop: number): number {
  const tops = new Map(next.blocks.map((block) => [block.id, block.top]));
  const inView = previous.blocks.filter((block) => block.top + block.height > viewTop).sort((left, right) => left.top - right.top);
  for (const block of inView) {
    const top = tops.get(block.id);
    if (top !== undefined) return top - block.top;
  }
  return 0;
}

export function layoutTimeline(blocks: readonly Block[], gaps: readonly IdleGap[], options: LayoutOptions): TimelineLayout {
  if (blocks.length === 0) return { height: 0, rows: [], blocks: [], ticks: [] };
  const first = Math.min(...blocks.map((block) => block.start));
  const last = Math.max(...blocks.map((block) => block.end ?? options.now), ...gaps.map((gap) => gap.end));
  const ordered = [...gaps].sort((left, right) => left.start - right.start);

  const rows: TimelineRow[] = [];
  let top = 0;
  let cursor = first;
  const activeRow = (start: number, end: number) => {
    const height = Math.max(options.minBlockPx, ((end - start) / 60_000) * options.pxPerMinute);
    rows.push({ kind: "active", top, height, start, end });
    top += height;
  };
  for (const gap of ordered) {
    if (gap.start > cursor) activeRow(cursor, gap.start);
    rows.push({ kind: "gap", top, height: options.gapPx, gap });
    top += options.gapPx;
    cursor = gap.end;
  }
  if (last > cursor) activeRow(cursor, last);

  const yAt = (at: number): number => {
    for (const row of rows) {
      if (row.kind === "active" && at >= row.start && at <= row.end) {
        return row.top + Math.min(row.height, ((at - row.start) / 60_000) * options.pxPerMinute);
      }
      if (row.kind === "gap" && at >= row.gap.start && at <= row.gap.end) return at === row.gap.start ? row.top : row.top + row.height;
    }
    return at < first ? 0 : top;
  };

  // Lanes go by drawn extent, not by time, so a short turn drawn at the
  // floor height never covers the next one in its column.
  const drawn = joinBackToBack(blocks, ordered, (options.minBlockPx / options.pxPerMinute) * 60_000, options.now);
  const laid: LaidOutBlock[] = [];
  for (const column of new Set(drawn.map((block) => block.column))) {
    const inColumn = drawn.filter((block) => block.column === column).sort((left, right) => left.start - right.start);
    let cluster: LaidOutBlock[] = [];
    let clusterBottom = -Infinity;
    const laneBottoms: number[] = [];
    const flush = () => {
      const lanes = Math.max(1, ...cluster.map((block) => block.lane + 1));
      for (const block of cluster) block.lanes = lanes;
      cluster = [];
      laneBottoms.length = 0;
    };
    for (const block of inColumn) {
      const end = block.end ?? options.now;
      const blockTop = yAt(block.start);
      const height = Math.max(options.minBlockPx, yAt(end) - blockTop);
      if (blockTop >= clusterBottom) flush();
      let lane = laneBottoms.findIndex((bottom) => bottom <= blockTop);
      if (lane === -1) lane = laneBottoms.length;
      laneBottoms[lane] = blockTop + height;
      clusterBottom = Math.max(clusterBottom, blockTop + height);
      const laidBlock: LaidOutBlock = { ...block, top: blockTop, height, lane, lanes: 1 };
      cluster.push(laidBlock);
      laid.push(laidBlock);
    }
    flush();
  }

  const ticks: { top: number; at: number }[] = [];
  const stepMin = TICK_STEPS_MIN.find((step) => step * options.pxPerMinute >= options.tickSpacingPx) ?? 1440;
  for (const row of rows) {
    if (row.kind !== "active") continue;
    ticks.push({ top: row.top, at: row.start });
    const stepMs = stepMin * 60_000;
    for (let at = Math.ceil((row.start + 1) / stepMs) * stepMs; at < row.end; at += stepMs) {
      const tickTop = yAt(at);
      if (tickTop - ticks[ticks.length - 1]!.top >= options.tickSpacingPx && row.top + row.height - tickTop >= options.tickSpacingPx / 2) {
        ticks.push({ top: tickTop, at });
      }
    }
  }
  return { height: top, rows, blocks: laid, ticks };
}
