// Times, durations and labels in the pages' words.

export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `${days}d` : `${days}d ${restHours}h`;
}

/** Hours like "2.6h" and minutes like "44m", as a stat tile shows them. */
export function compactDuration(ms: number | null): string {
  if (ms === null) return "–";
  if (ms < 60 * 60_000) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  const hours = ms / (60 * 60_000);
  return hours < 10 ? `${hours.toFixed(1)}h` : `${Math.round(hours)}h`;
}

// One formatter each, built once. toLocaleTimeString with options builds a
// new Intl.DateTimeFormat on every call, and a run page formats thousands of
// times per render.
const CLOCK = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const DATE_TIME = new Intl.DateTimeFormat([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const SHORT_DAY = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });

export function clock(at: number): string {
  return CLOCK.format(at);
}

export function dateTime(at: number): string {
  return DATE_TIME.format(at);
}

export function shortDay(day: string): string {
  const date = new Date(`${day}T12:00:00`);
  return Number.isNaN(date.getTime()) ? day : SHORT_DAY.format(date);
}

/** The local time zone's short name, such as "EST", for the timeline's corner. */
export function zoneName(): string {
  const part = new Intl.DateTimeFormat([], { timeZoneName: "short" }).formatToParts(new Date()).find((entry) => entry.type === "timeZoneName");
  return part?.value ?? "";
}

/** "claude-opus-5-5" → "Opus 5.5", "gpt-6.2-sol" → "GPT-6.2 Sol"; anything else as it came. */
export function modelName(model: string | null): string {
  if (model === null) return "Unknown model";
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(model);
  if (claude !== null) return `${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}.${claude[3]}`;
  const gpt = /^gpt-([\d.]+)(?:-([a-z]+))?/.exec(model);
  if (gpt !== null) return `GPT-${gpt[1]}${gpt[2] === undefined ? "" : ` ${gpt[2][0]!.toUpperCase()}${gpt[2].slice(1)}`}`;
  return model;
}

export function initials(label: string): string {
  const words = label.split(/\s+/).filter(Boolean);
  return words.length === 0 ? "?" : words.slice(0, 2).map((word) => word[0]!.toUpperCase()).join("");
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Dollars as a stat shows them: cents under $1,000, whole dollars above, "–" for none. */
export function usd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "–";
  const whole = Math.abs(value) >= 1000;
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}

/** Large counts in short form: 980, 12.4K, 3.2M, 1.1B. */
export function compactCount(value: number): string {
  const abs = Math.abs(value);
  for (const [size, suffix] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) {
    if (abs >= size) {
      const scaled = value / size;
      return `${Math.abs(scaled) >= 100 ? Math.round(scaled) : Number(scaled.toFixed(1))}${suffix}`;
    }
  }
  return String(Math.round(value));
}

/** A rate from 0 to 1 as a percentage, such as 70.7%; "–" for none. */
export function percent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "–";
  const value = Math.round(rate * 1000) / 10;
  return `${value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)}%`;
}
