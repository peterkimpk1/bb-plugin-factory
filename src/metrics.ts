// The metrics contract (FV-7, NM-3437, version 1 draft). The dashboard
// computes no metric: it runs the project's metrics command and renders the
// JSON document that command prints. This schema is the only place that
// knows the document's shape. It accepts fields it does not know, so FV-7 can
// add to the draft without breaking the page.
import { z } from "zod";

/**
 * The example metrics command. `--silent` keeps npm's banner out of stdout,
 * which must hold only the JSON document.
 */
export const METRICS_COMMAND_EXAMPLE = "npm run --silent metrics:factory -- --since {since} --until {until} --json";

/**
 * Whether each section of a report covers what it names. Only the BB server
 * host reports BB activity; other hosts mark it `unavailable` and send zeros
 * and nulls there. A document without `coverage` is complete, and so is a
 * section it leaves out. Any other value, or a `coverage` that is not an
 * object, counts as unavailable, so a section is never read as real zeros by
 * mistake.
 *
 * `bbActivityAndPullRequests` covers the figures that need both sources:
 * the kickoff cycle times and turns per merged PR. It is complete only when
 * the report says so and both `bbActivity` and `pullRequests` are complete.
 * A report that leaves it out derives it from those two.
 */
export type CoverageSection = "pullRequests" | "bbActivity" | "verification" | "bbActivityAndPullRequests" | "spending" | "scorers";
export type Coverage = Record<CoverageSection, "complete" | "unavailable">;
/**
 * `spending` and `scorers` are optional sections. Each is complete only when
 * the document has it and its coverage does not say otherwise; a document
 * from before them, or one whose section is damaged, reads it unavailable,
 * never as zero spend. The document-level transform below applies that.
 */
const coverageSchema = z.unknown().optional().transform((value): Coverage => {
  const record = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const section = (key: CoverageSection) =>
    value === undefined || (record !== null && (record[key] === undefined || record[key] === "complete")) ? "complete" : "unavailable";
  const pullRequests = section("pullRequests");
  const bbActivity = section("bbActivity");
  const both = section("bbActivityAndPullRequests") === "complete" && pullRequests === "complete" && bbActivity === "complete";
  return {
    pullRequests,
    bbActivity,
    verification: section("verification"),
    bbActivityAndPullRequests: both ? "complete" : "unavailable",
    spending: section("spending"),
    scorers: section("scorers"),
  };
});

const count = z.number().finite().nonnegative().catch(0);
const stat = z
  .object({
    medianMs: z.number().finite().nonnegative().nullable().catch(null),
    p75Ms: z.number().finite().nonnegative().nullable().catch(null),
    n: z.number().int().nonnegative().nullable().catch(null),
  })
  .catch({ medianMs: null, p75Ms: null, n: null });

const usd = z.number().finite().nonnegative().catch(0);
const share = z.number().finite().min(0).max(1).catch(0);
const rate = z.number().finite().min(0).max(1).nullable().catch(null);
const breakdownRow = z.object({ label: z.string().catch("Unknown"), costUsd: usd, tokens: count, share });
const breakdown = z.array(breakdownRow).catch([]);
const ZERO_TOKENS = { uncachedInput: 0, cachedInput: 0, cacheWrite: 0, output: 0, processed: 0 };

/** The optional spending section: what scripts/factory-spending.mjs prints. */
const spendingSchema = z.object({
  currency: z.literal("USD").catch("USD"),
  pricingSource: z.string().catch(""),
  pricing: z
    .object({ status: z.enum(["complete", "partial"]).catch("partial"), unpricedTokens: count, unpricedModels: z.array(z.string()).catch([]) })
    .catch({ status: "partial", unpricedTokens: 0, unpricedModels: [] }),
  totals: z.object({
    costUsd: usd,
    estimatedCostUsd: usd,
    loggedCostUsd: z.number().finite().nonnegative().nullable().catch(null),
    cacheSavingsUsd: usd,
    tokens: z.object({ uncachedInput: count, cachedInput: count, cacheWrite: count, output: count, processed: count }).catch(ZERO_TOKENS),
  }),
  mergedPrs: z.number().int().nonnegative().nullable().catch(null),
  costPerMergedPr: z.number().finite().nonnegative().nullable().catch(null),
  series: z.object({ days: z.array(z.string()).catch([]), costUsd: z.array(usd).catch([]), tokens: z.array(count).catch([]) }).catch({ days: [], costUsd: [], tokens: [] }),
  bySeat: breakdown,
  byStage: breakdown,
  byModel: z.array(breakdownRow.extend({ pricingStatus: z.enum(["listed", "alias", "logged", "unknown"]).catch("unknown") })).catch([]),
  byEpic: breakdown,
  notes: z.array(z.string()).catch([]),
});
export type Spending = z.infer<typeof spendingSchema>;
export type SpendingRow = Spending["bySeat"][number];

/** The optional scorers section: what scripts/scorers.mjs prints. */
const scorersSchema = z.object({
  firstPassVerification: z.object({ passedFirstPass: count, total: count, rate }).catch({ passedFirstPass: 0, total: 0, rate: null }),
  reviewRounds: z
    .object({
      median: z.number().finite().nonnegative().nullable().catch(null),
      p75: z.number().finite().nonnegative().nullable().catch(null),
      n: z.number().int().nonnegative().nullable().catch(null),
    })
    .catch({ median: null, p75: null, n: null }),
  revertedPullRequests: z
    .object({
      reverted: count,
      merged: count,
      rate,
      refs: z.array(z.object({ number: z.number().int().positive(), title: z.string().catch(""), revertedBy: z.string().catch("") })).catch([]),
    })
    .catch({ reverted: 0, merged: 0, rate: null, refs: [] }),
});
export type Scorers = z.infer<typeof scorersSchema>;

/**
 * An optional section: absent, null or damaged reads as null, so the rest of
 * the document still parses. A section must hold at least one of `keys` as an
 * object, so a stray value is not read as a section of fallbacks.
 */
const optionalSection = <T extends z.ZodType>(schema: T, keys: readonly string[]) =>
  z.preprocess(
    (value) => {
      const record = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
      return record !== null && keys.some((key) => typeof record[key] === "object" && record[key] !== null) ? record : null;
    },
    schema.nullable().catch(null),
  );

const documentSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  window: z.object({ since: z.string(), until: z.string(), bucket: z.string().catch("day") }),
  hosts: z.array(z.object({ bbHostId: z.string().catch(""), label: z.string().catch(""), ok: z.boolean().catch(false) })).catch([]),
  series: z.object({
    days: z.array(z.string()),
    prsOpened: z.array(count).catch([]),
    prsMerged: z.array(count).catch([]),
    runsStarted: z.array(count).catch([]),
    humanTurns: z.array(z.object({ start: count, steer: count, recover: count, review: count })).catch([]),
    verification: z.array(z.object({ passed: count, failed: count })).catch([]),
  }),
  totals: z.object({
    prsOpened: count,
    prsMerged: count,
    humanTurnsPerMergedPr: z.number().finite().nonnegative().nullable().catch(null),
  }),
  cycleTime: z
    .object({ kickoffToPr: stat, prToReady: stat, readyToMerge: stat, kickoffToMerge: stat })
    .catch({
      kickoffToPr: { medianMs: null, p75Ms: null, n: null },
      prToReady: { medianMs: null, p75Ms: null, n: null },
      readyToMerge: { medianMs: null, p75Ms: null, n: null },
      kickoffToMerge: { medianMs: null, p75Ms: null, n: null },
    }),
  verificationByRequirement: z
    .array(
      z.object({
        requirement: z.string(),
        script: z.string().catch(""),
        runs: count,
        failed: count,
        medianMs: z.number().finite().nonnegative().nullable().catch(null),
        leaseWaitMedianMs: z.number().finite().nonnegative().nullable().catch(null),
      }),
    )
    .catch([]),
  runsBySeat: z.array(z.object({ seat: z.string(), model: z.string().catch(""), runs: count })).catch([]),
  spending: optionalSection(spendingSchema, ["totals"]),
  scorers: optionalSection(scorersSchema, ["firstPassVerification", "reviewRounds", "revertedPullRequests"]),
  coverage: coverageSchema,
  coverageNotes: z.array(z.string()).catch([]).default([]),
});

export const metricsSchema = documentSchema.transform((doc) => ({
  ...doc,
  coverage: {
    ...doc.coverage,
    spending: doc.spending === null ? ("unavailable" as const) : doc.coverage.spending,
    scorers: doc.scorers === null ? ("unavailable" as const) : doc.coverage.scorers,
  },
}));
export type Metrics = z.infer<typeof metricsSchema>;
export type CycleStat = Metrics["cycleTime"]["kickoffToPr"];

export type MetricsParse = { ok: true; metrics: Metrics } | { ok: false; error: string };

/**
 * The command's stdout as a metrics document. It must be one JSON document;
 * a series shorter than `days` is padded with zeros so every chart lines up.
 */
export function parseMetrics(stdout: string): MetricsParse {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    // `npm run` without --silent prints "> package@version script" lines first.
    const banner = /^\s*> \S+@\S* /.test(stdout);
    return {
      ok: false,
      error: banner
        ? `The metrics command did not print one JSON document: its output starts with npm's banner. Run it with --silent, as in ${METRICS_COMMAND_EXAMPLE}.`
        : "The metrics command did not print one JSON document.",
    };
  }
  const parsed = metricsSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? "" : ` at ${issue.path.join(".") || "the top level"}`;
    return { ok: false, error: `The metrics JSON does not match contract version 1${where}: ${issue?.message ?? "invalid"}.` };
  }
  const metrics = parsed.data;
  const length = metrics.series.days.length;
  const pad = <T>(values: T[], zero: T): T[] => [...values.slice(0, length), ...Array.from({ length: Math.max(0, length - values.length) }, () => zero)];
  metrics.series.prsOpened = pad(metrics.series.prsOpened, 0);
  metrics.series.prsMerged = pad(metrics.series.prsMerged, 0);
  metrics.series.runsStarted = pad(metrics.series.runsStarted, 0);
  metrics.series.humanTurns = pad(metrics.series.humanTurns, { start: 0, steer: 0, recover: 0, review: 0 });
  metrics.series.verification = pad(metrics.series.verification, { passed: 0, failed: 0 });
  if (metrics.spending !== null) {
    const series = metrics.spending.series;
    const days = series.days.length;
    const fit = (values: number[]) => [...values.slice(0, days), ...Array.from({ length: Math.max(0, days - values.length) }, () => 0)];
    series.costUsd = fit(series.costUsd);
    series.tokens = fit(series.tokens);
  }
  return { ok: true, metrics };
}

/** One machine's parsed report, as the dashboard holds it. */
export type HostReport = { hostId: string; hostLabel: string; metrics: Metrics };

/**
 * Where the dashboard takes a section that covers the whole repository or all
 * of BB, so that any one complete report holds all of it:
 * - `pullRequests`: PRs opened and merged, PR to ready, ready to merge.
 * - `bbActivity`: runs started, your turns by kind and runs by seat. Only the
 *   BB server host reports it.
 * - `bbActivityAndPullRequests`: turns per merged PR and the kickoff cycle
 *   times, which need both of the above from one report.
 *
 * - `spending`: cost by day, seat, stage, model and epic, from the token
 *   ledger only the BB server host reads.
 * - `scorers`: first-pass verification, review rounds and reverted PRs.
 *
 * The report on screen is used when it has the section complete. Otherwise
 * the section comes whole from the newest report that has it complete, and is
 * never summed across hosts. A report that marks a section unavailable holds
 * zeros there, which are never drawn.
 */
export type WholeSection = "pullRequests" | "bbActivity" | "bbActivityAndPullRequests" | "spending" | "scorers";
export type SectionSource =
  | { kind: "own" }
  | { kind: "host"; hostLabel: string; metrics: Metrics }
  | { kind: "unavailable"; notes: string[] };

export function sectionSource(section: WholeSection, shown: HostReport, reports: readonly HostReport[]): SectionSource {
  if (shown.metrics.coverage[section] === "complete") return { kind: "own" };
  const source = reports
    .filter((report) => report.hostId !== shown.hostId && report.metrics.coverage[section] === "complete")
    .sort((a, b) => Date.parse(b.metrics.generatedAt) - Date.parse(a.metrics.generatedAt))[0];
  if (source !== undefined) return { kind: "host", hostLabel: source.hostLabel, metrics: source.metrics };
  return { kind: "unavailable", notes: notesOf([shown, ...reports]) };
}

/**
 * Verification receipts are host-local, so the section is each host's own:
 * the total adds up only the hosts that report it complete, and names the
 * hosts that do not, with their notes. With none complete it is unavailable.
 */
export type VerificationRow = Metrics["verificationByRequirement"][number] & { hostLabel: string };
export type VerificationSource = {
  /** Hosts whose verification is in the total. */
  hosts: string[];
  /** Hosts that report verification unavailable. */
  missing: { hostLabel: string; notes: string[] }[];
  days: string[];
  series: { passed: number; failed: number }[];
  /** One row per requirement and host. */
  rows: VerificationRow[];
};

export function verificationSource(reports: readonly HostReport[]): VerificationSource {
  const complete = reports.filter((report) => report.metrics.coverage.verification === "complete");
  const missing = reports
    .filter((report) => report.metrics.coverage.verification !== "complete")
    .map((report) => ({ hostLabel: report.hostLabel, notes: notesOf([report]) }));
  const days = [...new Set(complete.flatMap((report) => report.metrics.series.days))].sort();
  const series = days.map((day) => {
    let passed = 0;
    let failed = 0;
    for (const report of complete) {
      const index = report.metrics.series.days.indexOf(day);
      const value = index === -1 ? undefined : report.metrics.series.verification[index];
      passed += value?.passed ?? 0;
      failed += value?.failed ?? 0;
    }
    return { passed, failed };
  });
  const rows = complete.flatMap((report) => report.metrics.verificationByRequirement.map((row) => ({ ...row, hostLabel: report.hostLabel })));
  return { hosts: complete.map((report) => report.hostLabel), missing, days, series, rows };
}

/** Every section's source for the report on screen. */
export type DashboardSources = Record<WholeSection, SectionSource> & { verification: VerificationSource };
export function dashboardSources(shown: HostReport, reports: readonly HostReport[]): DashboardSources {
  const all = reports.some((report) => report.hostId === shown.hostId) ? reports : [shown, ...reports];
  return {
    pullRequests: sectionSource("pullRequests", shown, all),
    bbActivity: sectionSource("bbActivity", shown, all),
    bbActivityAndPullRequests: sectionSource("bbActivityAndPullRequests", shown, all),
    spending: sectionSource("spending", shown, all),
    scorers: sectionSource("scorers", shown, all),
    verification: verificationSource(all),
  };
}

/**
 * Whether any report has the optional section at all, complete or not. With
 * none, the project's metrics command does not report it yet, which the page
 * says plainly instead of calling it unavailable.
 */
export function sectionReported(section: "spending" | "scorers", reports: readonly HostReport[]): boolean {
  return reports.some((report) => report.metrics[section] !== null);
}

function notesOf(reports: readonly HostReport[]): string[] {
  return [...new Set(reports.flatMap((report) => report.metrics.coverageNotes))];
}
