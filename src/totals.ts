// BB's token totals read into token records: what each total adds since the
// one before it. What a total adds up depends on the provider, so each has a
// rule, and the counting follows Burn's reader of the same events (its
// extensions/bb/ledger.ts and harnesses.ts):
//
// - Claude Code: a total counts the main agent's calls since the provider run
//   began (thr_bghhsn944c's run da8ddec1ea-t3 total equals the 92 transcript
//   calls of its turns t1 to t3). Each run is its own counter.
// - Codex: one total per provider session keeps growing across runs, because
//   Codex seeds every resume and fork from the rollout's last token count
//   (codex-rs core/src/session/mod.rs). A native child's turns report their
//   own counter under the same session id; BB marks them with the parent's
//   tool call on `turn/started`, and they are counted apart.
// - Any other provider: one counter per session, as Burn reads them.
//
// Within a counter, as in Burn: a total that is a known counter plus its last
// call continues that counter; a lower total, or a fresh one equal to its own
// last call, starts a new counter and counts whole; any other total counts its
// growth over the newest counter, so a missed total is not lost and a repeat
// adds nothing.
import type { SlimEvent } from "./model";
import { processedTokens, type TokenCounts, type TokenRecord } from "./pricing";

type TokenEvent = Extract<SlimEvent, { type: "token-usage" }>;
type TotalsRule = {
  /** Each provider run is its own counter. */
  perRun: boolean;
  /** Native child turns keep their own counters under the session id. */
  childCounters: boolean;
  /** A record of exactly one call can take a long-context tier. */
  perCall: boolean;
};

const RULES: Readonly<Record<string, TotalsRule>> = {
  "claude-code": { perRun: true, childCounters: false, perCall: false },
  codex: { perRun: false, childCounters: true, perCall: true },
};
const OTHER: TotalsRule = { perRun: false, childCounters: false, perCall: false };

export function totalsRule(providerId: string | null | undefined): TotalsRule {
  return providerId != null && Object.hasOwn(RULES, providerId) ? RULES[providerId]! : OTHER;
}

const KEYS = ["uncachedInput", "cachedInput", "cacheWrite", "output"] as const;
/** Counters one key keeps at once, as in Burn: past this the smallest older one drops. */
const COUNTERS = 8;
const ONE_HOUR = 3_600_000;

const countsOf = (event: TokenCounts): TokenCounts => ({ uncachedInput: event.uncachedInput, cachedInput: event.cachedInput, cacheWrite: event.cacheWrite, output: event.output });
const same = (left: TokenCounts, right: TokenCounts) => KEYS.every((key) => left[key] === right[key]);
const minus = (left: TokenCounts, right: TokenCounts) => Object.fromEntries(KEYS.map((key) => [key, Math.max(0, left[key] - right[key])])) as TokenCounts;

function withCounter(total: TokenCounts, counters: readonly TokenCounts[]): TokenCounts[] {
  if (counters.length < COUNTERS) return [total, ...counters];
  const smallest = counters.reduce((min, counter, index) => (processedTokens(counter) < processedTokens(counters[min]!) ? index : min), 0);
  return [total, ...counters.filter((_, index) => index !== smallest)];
}

/** What a total adds to a key's counters, newest first, and the counters it leaves. */
function addedBy(counters: readonly TokenCounts[], total: TokenCounts, last: TokenCounts | null): { added: TokenCounts; counters: TokenCounts[] } {
  const index = last === null ? -1 : counters.findIndex((counter) => processedTokens(counter) + processedTokens(last) === processedTokens(total));
  if (index >= 0) return { added: minus(total, counters[index]!), counters: [total, ...counters.filter((_, at) => at !== index)] };
  const newest = counters[0];
  if (newest === undefined || (processedTokens(newest) > 0 && last !== null && same(total, last) && !same(total, newest)) || processedTokens(total) < processedTokens(newest)) {
    return { added: total, counters: withCounter(total, counters) };
  }
  return { added: minus(total, newest), counters: [total, ...counters.slice(1)] };
}

/** The native child turns among a thread's events: turn id to the parent's tool call. */
function childTurns(events: readonly SlimEvent[]): Map<string, string> {
  const turns = new Map<string, string>();
  for (const event of events) if (event.type === "turn-started" && event.turnId !== undefined && event.parentToolCallId !== undefined) turns.set(event.turnId, event.parentToolCallId);
  return turns;
}

function counterKey(rule: TotalsRule, event: TokenEvent, children: ReadonlyMap<string, string>): string {
  if (rule.perRun) return event.runId != null ? `run:${event.runId}` : `session:${event.sessionId ?? ""}`;
  const child = rule.childCounters && event.turnId != null ? children.get(event.turnId) : undefined;
  return child === undefined ? (event.sessionId ?? "") : `${event.sessionId ?? ""}:child:${child}`;
}

const byOrder = (events: readonly SlimEvent[]) => [...events].sort((left, right) => left.seq - right.seq);

/**
 * The thread's main-agent totals, oldest first, leaving out native child
 * counters: where a fork of it starts counting from.
 */
export function mainTotals(events: readonly SlimEvent[], providerId: string | null | undefined): { at: number; total: TokenCounts }[] {
  const rule = totalsRule(providerId);
  const children = childTurns(events);
  return byOrder(events).flatMap((event) => (event.type === "token-usage" && !counterKey(rule, event, children).includes(":child:") ? [{ at: event.at, total: countsOf(event) }] : []));
}

/**
 * Whether a fork's counter starts from its source's: a provider that keeps a
 * running total carries the source's into the fork (Codex does); a per-run
 * provider's fork runs count only their own calls (thr_qrhwh6ufhv's run
 * daf0bff737 total is exactly its 6 calls after the fork).
 */
export function forkCarriesTotal(providerId: string | null | undefined): boolean {
  return !totalsRule(providerId).perRun;
}

/**
 * One thread's token records from its slim events, oldest first, each priced
 * later by the model the thread last asked for and dated when BB reported the
 * total. `seed` is the source's total when the thread is a fork that carried
 * it over: the fork's first main counter starts there. A report read twice
 * (the same sequence) counts once.
 */
export function ledgerRecords(threadId: string, events: readonly SlimEvent[], options: { providerId?: string | null; seed?: TokenCounts | null } = {}): TokenRecord[] {
  const rule = totalsRule(options.providerId);
  const children = childTurns(events);
  const counters = new Map<string, TokenCounts[]>();
  const records: TokenRecord[] = [];
  const seen = new Set<number>();
  let seed = options.seed ?? null;
  let model: string | null = null;
  for (const event of byOrder(events)) {
    if (event.type === "request") model = event.model ?? model;
    if (event.type !== "token-usage" || seen.has(event.seq)) continue;
    seen.add(event.seq);
    const key = counterKey(rule, event, children);
    let known = counters.get(key) ?? [];
    if (known.length === 0 && seed !== null && !key.includes(":child:")) {
      known = [seed];
      seed = null;
    }
    const last = event.last ?? null;
    const { added, counters: next } = addedBy(known, countsOf(event), last);
    counters.set(key, next);
    if (processedTokens(added) === 0) continue;
    records.push({
      threadId,
      at: event.at,
      model: model ?? "unknown",
      ...added,
      ...(event.cacheTtlMs !== null && event.cacheTtlMs >= ONE_HOUR && added.cacheWrite > 0 ? { cacheWrite1h: added.cacheWrite } : {}),
      ...(rule.perCall && last !== null && same(added, last) ? { perCall: true } : {}),
    });
  }
  return records;
}
