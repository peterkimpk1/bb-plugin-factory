// What the pages read from the server, kept for this viewer while the page
// is open. A page seen before paints its last answer at once and then asks
// the server again; the answer replaces what is on screen only when it
// differs. Memory only: a reload starts empty, nothing is written to the
// browser's storage, and the pages work the same with nothing kept.
// No JSX here, so node:test runs it directly.
import { shareEqual } from "./share";

/** At most this many answers are kept, the least recently read dropped first. */
export const READS_KEPT = 32;
/** And at most this many characters of them, measured as JSON. */
export const READ_CHARS_KEPT = 4_000_000;

type Kept = { value: unknown; text: string };

const kept = new Map<string, Kept>();
let keptChars = 0;

/**
 * An answer as text, for telling a new answer from the one on screen. The
 * server's clock (`now`) is left out: it moves on every answer. A page that
 * draws from it (a running turn, a span ending now) also gets fields derived
 * from it (`window.until`), so its text changes with it anyway.
 */
export function readText(value: unknown): string {
  if (value !== null && typeof value === "object" && !Array.isArray(value) && "now" in value) {
    const { now: _now, ...rest } = value as Record<string, unknown>;
    return JSON.stringify(rest);
  }
  return JSON.stringify(value) ?? "undefined";
}

export function keptRead(key: string): Kept | undefined {
  const entry = kept.get(key);
  if (entry === undefined) return undefined;
  kept.delete(key);
  kept.set(key, entry);
  return entry;
}

export function keepRead(key: string, entry: Kept): void {
  const previous = kept.get(key);
  if (previous !== undefined) {
    kept.delete(key);
    keptChars -= previous.text.length;
  }
  if (entry.text.length > READ_CHARS_KEPT) return;
  kept.set(key, entry);
  keptChars += entry.text.length;
  for (const [oldest, value] of kept) {
    if (kept.size <= READS_KEPT && keptChars <= READ_CHARS_KEPT) break;
    kept.delete(oldest);
    keptChars -= value.text.length;
  }
}

/** For tests: forget every kept answer. */
export function forgetReads(): void {
  kept.clear();
  keptChars = 0;
}

export function keptCount(): { entries: number; chars: number } {
  return { entries: kept.size, chars: keptChars };
}

export type ReadState<T> = {
  /** Whose answer this is: the read's key. */
  key: string;
  /** The answer on screen: this key's, or the previous key's until this one's arrives. */
  data: T | undefined;
  /** `data` as `readText` saw it. */
  text: string | null;
  error: string | null;
  /** True until this key has an answer, kept or from the server. */
  loading: boolean;
};

/** The state a read opens with: the kept answer for `key` if there is one. */
export function openRead<T>(key: string, previous: ReadState<T> | null): ReadState<T> {
  const entry = keptRead(key);
  if (entry !== undefined) return { key, data: entry.value as T, text: entry.text, error: null, loading: false };
  // Nothing kept: the page keeps showing what it had (if anything) until the answer comes.
  return { key, data: previous?.data, text: previous?.text ?? null, error: null, loading: true };
}

/**
 * The server answered `key` with `value`. Keeps it, and returns the state to
 * show: the same object when nothing on screen would change, so React skips
 * the render.
 */
export function settleRead<T>(state: ReadState<T>, key: string, value: T): ReadState<T> {
  const text = readText(value);
  if (state.key !== key) {
    keepRead(key, { value, text });
    return state;
  }
  if (state.data !== undefined && state.text === text) {
    keepRead(key, { value: state.data, text });
    return state.loading || state.error !== null ? { ...state, loading: false, error: null } : state;
  }
  // What did not change keeps its objects, so only the rows that changed render again.
  const data = state.data === undefined ? value : shareEqual(state.data, value);
  keepRead(key, { value: data, text });
  return { key, data, text, error: null, loading: false };
}

/** The server failed to answer `key`: keep what is on screen and say why. */
export function failRead<T>(state: ReadState<T>, key: string, cause: unknown): ReadState<T> {
  if (state.key !== key) return state;
  const error = cause instanceof Error ? cause.message : String(cause);
  return state.error === error && !state.loading ? state : { ...state, error, loading: false };
}
