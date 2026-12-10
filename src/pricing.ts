// What one record of token usage costs, priced the way the Burn plugin prices
// it, so the Spending tab and Burn agree for the same threads and days.
//
// The table is Burn's list prices in USD per million tokens: its Anthropic
// table, which it prices Claude Code transcripts with, and its Codex table,
// which it prices Codex threads' BB token totals with. A model is
// looked up as written, then without a trailing "[..]" such as "[1m]". A
// record of one API call takes a model's long-context tier when its input
// passes the tier's threshold. One-hour cache writes cost 60% more than the
// listed write price. A positive logged cost wins over the estimate. A model
// with no price costs nothing and is reported as unpriced. Cache savings
// follow AI Usage: cache reads at the input price less the cache-read price.

export type Rates = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Price = Rates & { tiers?: readonly (Rates & { inputTokensAbove: number })[] };
export type PriceTable = Readonly<Record<string, Price>>;

export const PRICING_SOURCE = "Burn list prices, USD per million tokens";

/** Burn's Anthropic table (host artifact 4443cb56), copied as is. */
const ANTHROPIC_PRICES: PriceTable = {
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "claude-haiku-4-5-20251001": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }] },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-5-20251101": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-sonnet-4-5-20250929": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

const GPT_TIER = 272_000;
/** Burn's Codex table (OPENAI_CODEX_PRICES in Burn 0.9.3, commit b6c40aa0, the installed version), copied as is. */
const CODEX_PRICES: PriceTable = {
  "gpt-5.3-codex-spark": { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
  "gpt-5.5": { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 0, tiers: [{ inputTokensAbove: GPT_TIER, input: 10, output: 45, cacheRead: 1, cacheWrite: 0 }] },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25, tiers: [{ inputTokensAbove: GPT_TIER, input: 0.4, output: 1.8, cacheRead: 0.04, cacheWrite: 0.5 }] },
  "gpt-5.6-sol": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5, tiers: [{ inputTokensAbove: GPT_TIER, input: 8, output: 30, cacheRead: 0.8, cacheWrite: 10 }] },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5, tiers: [{ inputTokensAbove: GPT_TIER, input: 4, output: 18, cacheRead: 0.4, cacheWrite: 5 }] },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, tiers: [{ inputTokensAbove: GPT_TIER, input: 20, output: 75, cacheRead: 2, cacheWrite: 25 }] },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ inputTokensAbove: GPT_TIER, input: 0.2, output: 0.75, cacheRead: 0.02, cacheWrite: 0.25 }] },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, tiers: [{ inputTokensAbove: GPT_TIER, input: 4, output: 15, cacheRead: 0.4, cacheWrite: 5 }] },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, tiers: [{ inputTokensAbove: GPT_TIER, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }] },
};

/** Burn's two tables; no model is in both. */
export const BURN_PRICES: PriceTable = { ...ANTHROPIC_PRICES, ...CODEX_PRICES };

/**
 * How a record's cost was found: the model's listed price, its price after
 * dropping a "[..]" suffix, the cost the provider logged, or none at all.
 */
export const PRICING_STATUSES = ["listed", "alias", "logged", "unknown"] as const;
export type PricingStatus = (typeof PRICING_STATUSES)[number];

export function priceOf(model: string, table: PriceTable = BURN_PRICES): { price: Price; status: "listed" | "alias" } | null {
  if (Object.hasOwn(table, model)) return { price: table[model]!, status: "listed" };
  const base = model.replace(/\[[^\]]*\]$/, "");
  if (base !== model && Object.hasOwn(table, base)) return { price: table[base]!, status: "alias" };
  return null;
}

export type TokenCounts = {
  /** Input read at the full price: not from the cache and not written to it. */
  uncachedInput: number;
  /** Input read from the cache. */
  cachedInput: number;
  /** Input written to the cache. */
  cacheWrite: number;
  output: number;
};

/** Token usage for one thread at one time: one API call, or the change between two of BB's running totals. */
export type TokenRecord = TokenCounts & {
  threadId: string;
  at: number;
  model: string;
  /** How many of `cacheWrite` were one-hour writes. */
  cacheWrite1h?: number;
  /** One API call, so a long-context tier can apply. A record that adds up several calls is priced at base rates. */
  perCall?: boolean;
  /** The cost the provider logged, when it logged one. */
  loggedCostUsd?: number | null;
};

export type RecordCost = {
  costUsd: number;
  /** The list-price estimate; null when the model has no price. */
  estimatedCostUsd: number | null;
  loggedCostUsd: number | null;
  cacheSavingsUsd: number;
  pricingStatus: PricingStatus;
  processed: number;
};

const MILLION = 1_000_000;
const ONE_HOUR_WRITE_PREMIUM = 0.6;

export function processedTokens(counts: TokenCounts): number {
  return counts.uncachedInput + counts.cachedInput + counts.cacheWrite + counts.output;
}

function ratesFor(price: Price, record: TokenRecord): Rates {
  if (record.perCall !== true) return price;
  const input = record.uncachedInput + record.cachedInput + record.cacheWrite;
  let rates: Rates = price;
  let threshold = -1;
  for (const tier of price.tiers ?? []) {
    if (input > tier.inputTokensAbove && tier.inputTokensAbove > threshold) {
      rates = tier;
      threshold = tier.inputTokensAbove;
    }
  }
  return rates;
}

export function recordCost(record: TokenRecord, table: PriceTable = BURN_PRICES): RecordCost {
  const found = priceOf(record.model, table);
  let estimated: number | null = null;
  let savings = 0;
  if (found !== null) {
    const rates = ratesFor(found.price, record);
    const writes = (rates.cacheWrite * record.cacheWrite) / MILLION;
    const oneHour = Math.min(record.cacheWrite1h ?? 0, record.cacheWrite);
    const premium = oneHour > 0 && record.cacheWrite > 0 ? (writes * ONE_HOUR_WRITE_PREMIUM * oneHour) / record.cacheWrite : 0;
    estimated =
      (rates.input * record.uncachedInput) / MILLION +
      (rates.output * record.output) / MILLION +
      (rates.cacheRead * record.cachedInput) / MILLION +
      writes +
      premium;
    savings = (record.cachedInput * Math.max(0, found.price.input - found.price.cacheRead)) / MILLION;
  }
  const logged = typeof record.loggedCostUsd === "number" && Number.isFinite(record.loggedCostUsd) ? Math.max(0, record.loggedCostUsd) : null;
  const costUsd = logged !== null && logged > 0 ? logged : (estimated ?? logged ?? 0);
  return {
    costUsd,
    estimatedCostUsd: estimated,
    loggedCostUsd: logged,
    cacheSavingsUsd: savings,
    pricingStatus: found !== null ? found.status : logged !== null ? "logged" : "unknown",
    processed: processedTokens(record),
  };
}
