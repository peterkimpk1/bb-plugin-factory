// The date range a page shows: the last N days, or whole UTC days between two
// dates. A range travels as its key ("7d", "2026-12-01..2026-12-07") so a
// result can be stored and asked for by it. The metrics command receives its
// bounds through the {since} and {until} placeholders, as ISO times.

export type DateRange = { kind: "last"; days: LastDays } | { kind: "between"; from: string; to: string };

/** The presets the range picker offers. */
export const LAST_DAYS = [1, 7, 14, 30] as const;
export type LastDays = (typeof LAST_DAYS)[number];

export const DEFAULT_RANGE_KEY = "7d";
/** The longest custom range, so one pick cannot ask a command for years. */
export const RANGE_MAX_DAYS = 92;

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Every key `parseRangeKey` can accept; the RPC contract checks keys against it. */
export const RANGE_KEY_PATTERN = /^(?:\d{1,2}d|\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2})$/;

const dayStart = (date: string): number => Date.parse(`${date}T00:00:00.000Z`);
const isDate = (value: string): boolean => DATE.test(value) && new Date(dayStart(value)).toISOString().slice(0, 10) === value;

export function rangeKey(range: DateRange): string {
  return range.kind === "last" ? `${range.days}d` : `${range.from}..${range.to}`;
}

/** A key as a range, or null when it is not one the picker could have made. */
export function parseRangeKey(key: string): DateRange | null {
  const last = /^(\d{1,2})d$/.exec(key);
  if (last !== null) {
    const days = Number(last[1]);
    return (LAST_DAYS as readonly number[]).includes(days) ? { kind: "last", days: days as LastDays } : null;
  }
  const between = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (between === null) return null;
  const [, from, to] = between as unknown as [string, string, string];
  if (!isDate(from) || !isDate(to) || from > to) return null;
  if ((dayStart(to) - dayStart(from)) / DAY_MS + 1 > RANGE_MAX_DAYS) return null;
  return { kind: "between", from, to };
}

/**
 * The range's bounds at `now`, in epoch milliseconds, `until` exclusive. The
 * last N days end now; dates cover whole UTC days, cut at now, as the metrics
 * days are UTC days.
 */
export function rangeBounds(range: DateRange, now: number): { since: number; until: number } {
  if (range.kind === "last") return { since: now - range.days * DAY_MS, until: now };
  const since = dayStart(range.from);
  return { since, until: Math.max(since + 1, Math.min(dayStart(range.to) + DAY_MS, now)) };
}

const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export function rangeLabel(range: DateRange): string {
  if (range.kind === "last") return range.days === 1 ? "Last 24 hours" : `Last ${range.days} days`;
  const from = SHORT.format(dayStart(range.from));
  return range.from === range.to ? from : `${from} – ${SHORT.format(dayStart(range.to))}`;
}

/** Whether a time falls inside the range at `now`. */
export function inRange(range: DateRange, now: number, at: number): boolean {
  const { since, until } = rangeBounds(range, now);
  return at >= since && at < until;
}

const PLACEHOLDERS = /\{(since|until)\}/g;
/** Whether a command takes the range through the {since} and {until} placeholders. */
export function takesRange(command: string): boolean {
  return /\{since\}/.test(command) && /\{until\}/.test(command);
}
/** The command with its placeholders filled. The values are ISO times, so they need no shell quoting. */
export function fillRange(command: string, bounds: { since: number; until: number }): string {
  const values = { since: new Date(bounds.since).toISOString(), until: new Date(bounds.until).toISOString() };
  return command.replace(PLACEHOLDERS, (_, name: "since" | "until") => values[name]);
}
