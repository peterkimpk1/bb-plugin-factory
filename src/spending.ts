// The metrics document's spending section, from the token usage the Factory
// ledger records. All pure: scripts/factory-spending.mjs feeds it a ledger
// and prints the result, and the dashboard only renders what it printed.
//
// Two sources, best first:
// - A Claude Code thread's transcript (src/transcripts.ts), read per API call
//   the way Burn reads it, so its spend reconciles with Burn exactly.
// - BB's token totals in the ledger (`token-usage` slim events), read per
//   provider by src/totals.ts: Claude Code's count each provider run, Codex's
//   keep growing across runs and carry over into a fork. A record is dated
//   when BB reported it and priced by the model the thread last asked for.
//   LEDGER_NOTE says what these records leave out, and the section's notes
//   carry it whenever they are used.
// Days are UTC days, as Burn's are.
import { columnFor } from "./columns";
import { slimEvent, type RawEvent } from "./events";
import { COLUMN_LABELS, COLUMNS, type SlimEvent } from "./model";
import { BURN_PRICES, PRICING_SOURCE, processedTokens, recordCost, type PriceTable, type PricingStatus, type TokenCounts, type TokenRecord } from "./pricing";
import { groupRuns } from "./runs";
import { forkCarriesTotal, ledgerRecords, mainTotals } from "./totals";

export { tokenCounts } from "./tokens";
export { ledgerRecords } from "./totals";

const DAY = 86_400_000;
export const UNKNOWN_SEAT = "Unknown";
export const UNATTRIBUTED = "Unattributed";
/** The stage of spend on a thread the ledger has no facts for. */
export const UNKNOWN_STAGE = "Unknown";

const ZERO: TokenCounts = { uncachedInput: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
const KEYS = ["uncachedInput", "cachedInput", "cacheWrite", "output"] as const;

export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** What spend from BB's token totals leaves out, for the section's notes. */
export const LEDGER_NOTE =
  "Spend from BB's token totals cannot apply a long-context price tier to a total of several calls, and dates each total when BB reported it. For Claude Code it also leaves out subagents and misses any provider run whose last total BB replaced before the index read it. Spend from Claude Code transcripts has none of these limits.";

/** A thread as the ledger knows it, with whatever attribution its task gave. */
export type LedgerThread = {
  id: string;
  parentId: string | null;
  title: string;
  createdAt?: number;
  /** BB's provider, which says what its token totals add up (src/totals.ts). */
  providerId?: string | null;
  /** The thread it was forked from. */
  sourceThreadId?: string | null;
  /** The routing seat BB recorded for the thread's first request. */
  seat?: string | null;
  /** The epic its task belongs to, such as NM-3429. */
  epic?: string | null;
  /** Labels on its task, lowercased. */
  taskLabels?: readonly string[];
};
export type Attribution = { seat: string; stage: string; epic: string | null };

/**
 * Seat, stage and epic per thread. The stage is the run column the timeline
 * uses. A thread without an epic takes its run's: the root's, else the first
 * member's that has one.
 */
export function attributeThreads(threads: readonly LedgerThread[]): Map<string, Attribution> {
  const facts = threads.map((entry) => ({
    id: entry.id,
    parentId: entry.parentId,
    projectId: "",
    environmentId: null,
    providerId: "",
    title: entry.title,
    status: "idle",
    createdAt: entry.createdAt ?? 0,
    updatedAt: entry.createdAt ?? 0,
    archivedAt: null,
    originPluginId: null,
    branch: null,
    hostId: null,
    hasPendingInteraction: false,
  }));
  const runs = groupRuns(facts, new Map());
  const byId = new Map(threads.map((entry) => [entry.id, entry]));
  const runEpic = new Map<string, string | null>();
  for (const [root, members] of runs.members) {
    runEpic.set(root, members.map((id) => byId.get(id)?.epic ?? null).find((epic) => epic !== null) ?? null);
  }
  const result = new Map<string, Attribution>();
  for (const entry of threads) {
    const root = runs.rootOf.get(entry.id);
    const stage = columnFor({ depth: runs.depthOf.get(entry.id) ?? 0, title: entry.title, taskLabels: entry.taskLabels ?? [], trailStep: null });
    result.set(entry.id, {
      seat: entry.seat ?? UNKNOWN_SEAT,
      stage: COLUMN_LABELS[stage],
      epic: entry.epic ?? (root === undefined ? null : (runEpic.get(root) ?? null)),
    });
  }
  return result;
}

export type SpendingTokens = TokenCounts & { processed: number };
export type SpendingRow = { label: string; costUsd: number; tokens: number; share: number };
export type ModelRow = SpendingRow & { pricingStatus: PricingStatus };

/** The metrics document's `spending` section. */
export type Spending = {
  currency: "USD";
  pricingSource: string;
  pricing: { status: "complete" | "partial"; unpricedTokens: number; unpricedModels: string[] };
  totals: { costUsd: number; estimatedCostUsd: number; loggedCostUsd: number | null; cacheSavingsUsd: number; tokens: SpendingTokens };
  mergedPrs: number | null;
  /** Null with no merged pull requests, or when spending is not complete. */
  costPerMergedPr: number | null;
  series: { days: string[]; costUsd: number[]; tokens: number[] };
  bySeat: SpendingRow[];
  byStage: SpendingRow[];
  byModel: ModelRow[];
  byEpic: SpendingRow[];
  notes: string[];
};

export type SpendingInput = {
  since: number;
  until: number;
  records: readonly TokenRecord[];
  attribution: ReadonlyMap<string, Attribution>;
  mergedPrs: number | null;
  coverage: "complete" | "unavailable";
  prices?: PriceTable;
  notes?: readonly string[];
};

const money = (value: number) => Number(value.toFixed(6));

type Bucket = { costUsd: number; tokens: number };
function add(buckets: Map<string, Bucket>, label: string, costUsd: number, tokens: number): void {
  const bucket = buckets.get(label) ?? { costUsd: 0, tokens: 0 };
  bucket.costUsd += costUsd;
  bucket.tokens += tokens;
  buckets.set(label, bucket);
}

/** Largest first, with the bucket nobody could attribute last. */
function rows(buckets: Map<string, Bucket>, total: number, last: string | null): SpendingRow[] {
  return [...buckets.entries()]
    .map(([label, bucket]) => ({ label, costUsd: money(bucket.costUsd), tokens: bucket.tokens, share: total > 0 ? Number((bucket.costUsd / total).toFixed(4)) : 0 }))
    .sort((left, right) => Number(left.label === last) - Number(right.label === last) || right.costUsd - left.costUsd || right.tokens - left.tokens || left.label.localeCompare(right.label));
}

export function spendingReport(input: SpendingInput): Spending {
  const prices = input.prices ?? BURN_PRICES;
  const days: string[] = [];
  for (let at = Math.floor(input.since / DAY) * DAY; at < input.until; at += DAY) days.push(utcDay(at));
  const dayIndex = new Map(days.map((day, index) => [day, index]));
  const dailyCost = days.map(() => 0);
  const dailyTokens = days.map(() => 0);
  const tokens: TokenCounts = { ...ZERO };
  let costUsd = 0;
  let estimated = 0;
  let logged: number | null = null;
  let savings = 0;
  let unpricedTokens = 0;
  const unpriced = new Set<string>();
  const seats = new Map<string, Bucket>();
  const stages = new Map<string, Bucket>(COLUMNS.map((column) => [COLUMN_LABELS[column], { costUsd: 0, tokens: 0 }]));
  const models = new Map<string, Bucket>();
  const modelStatus = new Map<string, PricingStatus>();
  const epics = new Map<string, Bucket>();

  for (const record of input.records) {
    if (!(record.at >= input.since && record.at < input.until)) continue;
    const index = dayIndex.get(utcDay(record.at));
    if (index === undefined) continue;
    const cost = recordCost(record, prices);
    costUsd += cost.costUsd;
    estimated += cost.estimatedCostUsd ?? 0;
    if (cost.loggedCostUsd !== null) logged = (logged ?? 0) + cost.loggedCostUsd;
    savings += cost.cacheSavingsUsd;
    for (const key of KEYS) tokens[key] += record[key];
    dailyCost[index] += cost.costUsd;
    dailyTokens[index] += cost.processed;
    if (cost.pricingStatus === "unknown") {
      unpricedTokens += cost.processed;
      unpriced.add(record.model);
    }
    const who = input.attribution.get(record.threadId);
    add(seats, who?.seat ?? UNKNOWN_SEAT, cost.costUsd, cost.processed);
    add(stages, who?.stage ?? UNKNOWN_STAGE, cost.costUsd, cost.processed);
    add(models, record.model, cost.costUsd, cost.processed);
    const known = modelStatus.get(record.model);
    if (known === undefined || known === "unknown") modelStatus.set(record.model, cost.pricingStatus);
    add(epics, who?.epic ?? UNATTRIBUTED, cost.costUsd, cost.processed);
  }

  // The four run columns always, in run order; Unknown only when some spend has no thread facts.
  const stageRows = [...COLUMNS.map((column) => COLUMN_LABELS[column]), ...(stages.has(UNKNOWN_STAGE) ? [UNKNOWN_STAGE] : [])].map((label) => {
    const bucket = stages.get(label)!;
    return { label, costUsd: money(bucket.costUsd), tokens: bucket.tokens, share: costUsd > 0 ? Number((bucket.costUsd / costUsd).toFixed(4)) : 0 };
  });
  const merged = input.mergedPrs;
  return {
    currency: "USD",
    pricingSource: PRICING_SOURCE,
    pricing: { status: unpricedTokens > 0 ? "partial" : "complete", unpricedTokens, unpricedModels: [...unpriced].sort() },
    totals: {
      costUsd: money(costUsd),
      estimatedCostUsd: money(estimated),
      loggedCostUsd: logged === null ? null : money(logged),
      cacheSavingsUsd: money(savings),
      tokens: { ...tokens, processed: processedTokens(tokens) },
    },
    mergedPrs: merged,
    costPerMergedPr: merged !== null && merged > 0 && input.coverage === "complete" ? money(costUsd / merged) : null,
    series: { days, costUsd: dailyCost.map(money), tokens: dailyTokens },
    bySeat: rows(seats, costUsd, UNKNOWN_SEAT),
    byStage: stageRows,
    byModel: rows(models, costUsd, null).map((row) => ({ ...row, pricingStatus: modelStatus.get(row.label) ?? "unknown" })),
    byEpic: rows(epics, costUsd, UNATTRIBUTED),
    notes: [...(input.notes ?? [])],
  };
}

export type ThreadSpend = { threadId: string; costUsd: number; tokens: SpendingTokens; days: { day: string; costUsd: number; tokens: SpendingTokens }[] };

/** Spend per thread and UTC day, unrounded: the shape Burn reports, for reconciling with it. */
export function threadSpend(records: readonly TokenRecord[], prices: PriceTable = BURN_PRICES): ThreadSpend[] {
  const threads = new Map<string, { costUsd: number; tokens: SpendingTokens; days: Map<string, { costUsd: number; tokens: SpendingTokens }> }>();
  const empty = (): SpendingTokens => ({ ...ZERO, processed: 0 });
  const tally = (into: { costUsd: number; tokens: SpendingTokens }, record: TokenRecord, cost: number) => {
    into.costUsd += cost;
    for (const key of KEYS) into.tokens[key] += record[key];
    into.tokens.processed += processedTokens(record);
  };
  for (const record of records) {
    const cost = recordCost(record, prices).costUsd;
    const thread = threads.get(record.threadId) ?? { costUsd: 0, tokens: empty(), days: new Map() };
    tally(thread, record, cost);
    const day = utcDay(record.at);
    const bucket = thread.days.get(day) ?? { costUsd: 0, tokens: empty() };
    tally(bucket, record, cost);
    thread.days.set(day, bucket);
    threads.set(record.threadId, thread);
  }
  return [...threads.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([threadId, thread]) => ({
      threadId,
      costUsd: thread.costUsd,
      tokens: thread.tokens,
      days: [...thread.days.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([day, bucket]) => ({ day, ...bucket })),
    }));
}

// ---------- the script's input ----------

/**
 * What scripts/factory-spending.mjs reads: a window, the merged pull request
 * count, and token usage as records, as the ledger's slim events per thread,
 * or as raw BB events per thread (`bb thread log --json`). `transcripts` holds
 * per-call records read from a thread's Claude Code transcripts; a thread
 * there is priced from them alone, and its ledger events are not used. Thread
 * facts give seat, stage and epic, and each thread's `providerId` and
 * `sourceThreadId` say how its token totals count (src/totals.ts); a thread
 * that names no provider is read as one running total per session, which
 * never counts a total twice. `prices` adds to or replaces Burn's table,
 * as Burn's own `prices` input does. `--db` builds this from the plugin's
 * store.
 */
export type SpendingCommandInput = {
  window: { since: string | number; until: string | number };
  mergedPrs?: number | null;
  coverage?: "complete" | "unavailable";
  records?: (Omit<TokenRecord, "at"> & { at: string | number })[];
  threads?: LedgerThread[];
  events?: Record<string, (SlimEvent | RawEvent)[]>;
  transcripts?: Record<string, (Omit<TokenRecord, "at"> & { at: string | number })[]>;
  prices?: PriceTable;
  notes?: string[];
};

function instant(value: unknown, what: string): number {
  const at = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(at)) throw new Error(`${what} is not a time.`);
  return at;
}

function isRaw(event: SlimEvent | RawEvent): event is RawEvent {
  return typeof event.type === "string" && event.type.includes("/");
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function readRecords(list: SpendingCommandInput["records"], where: string): TokenRecord[] {
  return (list ?? []).map((record, index) => ({
    threadId: String(record.threadId),
    at: instant(record.at, `${where}[${index}].at`),
    model: typeof record.model === "string" && record.model !== "" ? record.model : "unknown",
    uncachedInput: nonNegative(record.uncachedInput),
    cachedInput: nonNegative(record.cachedInput),
    cacheWrite: nonNegative(record.cacheWrite),
    output: nonNegative(record.output),
    ...(record.cacheWrite1h === undefined ? {} : { cacheWrite1h: nonNegative(record.cacheWrite1h) }),
    ...(record.perCall === true ? { perCall: true } : {}),
    ...(typeof record.loggedCostUsd === "number" ? { loggedCostUsd: record.loggedCostUsd } : {}),
  }));
}

type InputSources = {
  records: TokenRecord[];
  transcriptThreads: string[];
  ledgerThreads: string[];
  /** Forks priced from BB's totals whose source has no total from before the fork. */
  unseededForks: string[];
};

/**
 * Where a fork's running total started: its source's last main total at or
 * before the fork, or null when the ledger has none. Undefined when the thread
 * is not a fork that carries its source's total over.
 */
function forkSeed(entry: LedgerThread | undefined, threads: ReadonlyMap<string, LedgerThread>, events: ReadonlyMap<string, SlimEvent[]>, forkedAt: number): TokenCounts | null | undefined {
  if (entry?.sourceThreadId == null || !forkCarriesTotal(entry.providerId)) return undefined;
  const source = threads.get(entry.sourceThreadId);
  const before = mainTotals(events.get(entry.sourceThreadId) ?? [], source?.providerId ?? entry.providerId).filter((item) => item.at <= forkedAt);
  return before.at(-1)?.total ?? null;
}

/** Every token record the input holds, and where each thread's came from. */
export function inputSources(input: SpendingCommandInput): InputSources {
  const records = readRecords(input.records, "records");
  const transcriptThreads = Object.keys(input.transcripts ?? {}).sort();
  for (const threadId of transcriptThreads) records.push(...readRecords(input.transcripts![threadId]!.map((record) => ({ ...record, threadId })), `transcripts.${threadId}`));
  const threads = new Map((input.threads ?? []).map((entry) => [entry.id, entry]));
  const events = slimEvents(input);
  const ledgerThreads: string[] = [];
  const unseededForks: string[] = [];
  for (const [threadId, slim] of events) {
    if (transcriptThreads.includes(threadId)) continue;
    const entry = threads.get(threadId);
    const firstTotal = Math.min(Infinity, ...slim.flatMap((event) => (event.type === "token-usage" ? [event.at] : [])));
    const seed = forkSeed(entry, threads, events, entry?.createdAt ?? firstTotal);
    const ledger = ledgerRecords(threadId, slim, { providerId: entry?.providerId, seed });
    if (ledger.length === 0) continue;
    ledgerThreads.push(threadId);
    if (seed === null) unseededForks.push(threadId);
    records.push(...ledger);
  }
  return { records, transcriptThreads, ledgerThreads: ledgerThreads.sort(), unseededForks: unseededForks.sort() };
}

/** Every token record the input holds: its records, its transcripts, then each other thread's events. */
export function inputRecords(input: SpendingCommandInput): TokenRecord[] {
  return inputSources(input).records;
}

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`;
}

function slimEvents(input: SpendingCommandInput): Map<string, SlimEvent[]> {
  const parents = new Map((input.threads ?? []).map((entry) => [entry.id, entry.parentId]));
  const result = new Map<string, SlimEvent[]>();
  for (const [threadId, events] of Object.entries(input.events ?? {})) {
    const context = { hasParent: (parents.get(threadId) ?? null) !== null };
    result.set(
      threadId,
      events.flatMap((event) => {
        if (!isRaw(event)) return [event];
        const entry = slimEvent(event, context);
        return entry === null ? [] : [entry];
      }),
    );
  }
  return result;
}

/** Thread facts, each with the seat of its first request when the facts name none. */
function inputThreads(input: SpendingCommandInput): LedgerThread[] {
  const seats = new Map<string, string>();
  for (const [threadId, events] of slimEvents(input)) {
    const first = [...events].sort((left, right) => left.seq - right.seq).find((event) => event.type === "request");
    if (first?.type === "request" && typeof first.seat === "string") seats.set(threadId, first.seat);
  }
  return (input.threads ?? []).map((entry) => ({ ...entry, seat: entry.seat ?? seats.get(entry.id) ?? null }));
}

export function spendingFromInput(input: SpendingCommandInput): Spending {
  if (input === null || typeof input !== "object" || typeof input.window !== "object" || input.window === null) throw new Error("The input has no window.");
  const since = instant(input.window.since, "window.since");
  const until = instant(input.window.until, "window.until");
  if (!(since < until)) throw new Error("window.since must come before window.until.");
  const merged = input.mergedPrs;
  const sources = inputSources(input);
  // The notes count only threads with spend in the window: a thread carried for a fork's starting total is not priced.
  const spent = new Set(sources.records.flatMap((record) => (record.at >= since && record.at < until ? [record.threadId] : [])));
  const transcriptThreads = sources.transcriptThreads.filter((id) => spent.has(id)).length;
  const ledgerThreads = sources.ledgerThreads.filter((id) => spent.has(id)).length;
  const notes = [...(input.notes ?? [])];
  if (transcriptThreads > 0) notes.push(`${plural(transcriptThreads, "thread")} priced per call from Claude Code transcripts, as Burn prices them.`);
  if (ledgerThreads > 0) notes.push(`${plural(ledgerThreads, "thread")} priced from BB's token totals. ${LEDGER_NOTE}`);
  const unseeded = sources.unseededForks.filter((id) => spent.has(id)).length;
  if (unseeded === 1) notes.push("1 forked thread priced from BB's token totals has no total from its source before the fork, so its first total may count the source's tokens again.");
  if (unseeded > 1) notes.push(`${unseeded} forked threads priced from BB's token totals have no total from their sources before the fork, so their first totals may count their sources' tokens again.`);
  return spendingReport({
    since,
    until,
    records: sources.records,
    attribution: attributeThreads(inputThreads(input)),
    mergedPrs: typeof merged === "number" && Number.isFinite(merged) && merged >= 0 ? merged : null,
    coverage: input.coverage === "unavailable" ? "unavailable" : "complete",
    prices: input.prices === undefined ? BURN_PRICES : { ...BURN_PRICES, ...input.prices },
    notes,
  });
}
