// BB's token usage report read into the four counts pricing needs.
//
// Providers fill BB's breakdown differently. Claude Code reports input
// without the cache and the cache reads and writes beside it; Codex reports
// input with its cache reads inside. Both report `totalTokens` as every token
// counted once, so the uncached input is what is left of the total after
// output, cache reads and cache writes. That holds for both, so neither needs
// to be named.
import type { TokenCounts } from "./pricing";

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/** One of BB's `tokenUsage` breakdowns (`total` or `last`); null when it is not one. */
export function tokenCounts(breakdown: unknown): TokenCounts | null {
  if (breakdown === null || typeof breakdown !== "object" || Array.isArray(breakdown)) return null;
  const value = breakdown as Record<string, unknown>;
  const input = count(value.inputTokens);
  const cached = count(value.cachedInputTokens) ?? 0;
  const output = count(value.outputTokens);
  if (input === null || output === null) return null;
  const cacheWrite = count(value.cacheWriteInputTokens) ?? 0;
  const cachedInput = count(value.cacheReadInputTokens) ?? Math.max(0, cached - cacheWrite);
  const total = count(value.totalTokens);
  const rest = total === null ? -1 : total - output - cachedInput - cacheWrite;
  // Without a usable total, input that covers the cache is taken to include it.
  const uncachedInput = rest >= 0 ? rest : input >= cachedInput + cacheWrite ? input - cachedInput - cacheWrite : input;
  return { uncachedInput, cachedInput, cacheWrite, output };
}
