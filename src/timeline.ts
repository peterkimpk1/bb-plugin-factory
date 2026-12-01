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
  blocks: readonly Block[],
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

export type LaidOutBlock = Block & { top: number; height: number; lane: number; lanes: number };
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
  /** Pixels per minute of active time; `autoScale` picks one. */
  pxPerMinute: number;
  gapPx: number;
  minBlockPx: number;
  /** Least pixels between two time labels. */
  tickSpacingPx: number;
};

/** A scale that fits a run's active time in about `targetPx`, within readable bounds. */
export function autoScale(activeMs: number, targetPx = 720): number {
  const minutes = Math.max(1, activeMs / 60_000);
  return Math.min(6, Math.max(0.25, targetPx / minutes));
}

const TICK_STEPS_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 720, 1440];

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

  const laid: LaidOutBlock[] = [];
  for (const column of new Set(blocks.map((block) => block.column))) {
    const inColumn = blocks.filter((block) => block.column === column).sort((left, right) => left.start - right.start);
    let cluster: LaidOutBlock[] = [];
    let clusterEnd = -Infinity;
    const laneEnds: number[] = [];
    const flush = () => {
      const lanes = Math.max(1, ...cluster.map((block) => block.lane + 1));
      for (const block of cluster) block.lanes = lanes;
      cluster = [];
      laneEnds.length = 0;
    };
    for (const block of inColumn) {
      const end = block.end ?? options.now;
      if (block.start >= clusterEnd) flush();
      let lane = laneEnds.findIndex((laneEnd) => laneEnd <= block.start);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = end;
      clusterEnd = Math.max(clusterEnd, end);
      const blockTop = yAt(block.start);
      const laidBlock: LaidOutBlock = { ...block, top: blockTop, height: Math.max(options.minBlockPx, yAt(end) - blockTop), lane, lanes: 1 };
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
