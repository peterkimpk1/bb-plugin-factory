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
export const METRICS_COMMAND_EXAMPLE = "npm run --silent metrics:factory -- --since 7d --json";

/**
 * Whether each section of a report covers what it names. Only the BB server
 * host reports BB activity; other hosts mark it `unavailable` and send zeros
 * and nulls there. A document without `coverage` is complete, and so is a
 * section it leaves out. Any other value, or a `coverage` that is not an
 * object, counts as unavailable, so a section is never read as real zeros by
 * mistake.
 */
const COVERAGE_SECTIONS = ["pullRequests", "bbActivity", "verification"] as const;
export type Coverage = Record<(typeof COVERAGE_SECTIONS)[number], "complete" | "unavailable">;
const coverageSchema = z.unknown().optional().transform((value): Coverage => {
  const record = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const section = (key: (typeof COVERAGE_SECTIONS)[number]) =>
    value === undefined || (record !== null && (record[key] === undefined || record[key] === "complete")) ? "complete" : "unavailable";
  return { pullRequests: section("pullRequests"), bbActivity: section("bbActivity"), verification: section("verification") };
});

const count = z.number().finite().nonnegative().catch(0);
const stat = z
  .object({
    medianMs: z.number().finite().nonnegative().nullable().catch(null),
    p75Ms: z.number().finite().nonnegative().nullable().catch(null),
    n: z.number().int().nonnegative().nullable().catch(null),
  })
  .catch({ medianMs: null, p75Ms: null, n: null });

export const metricsSchema = z.object({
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
  coverage: coverageSchema,
  coverageNotes: z.array(z.string()).catch([]).default([]),
});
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
  return { ok: true, metrics };
}

/** One machine's parsed report, as the dashboard holds it. */
export type HostReport = { hostId: string; hostLabel: string; metrics: Metrics };

/**
 * Where the dashboard takes BB activity (runs started, your turns, turns per
 * merged PR, kickoff cycle times, runs by seat) for the report on screen.
 * The BB server host reports it for every host's threads, so it is taken
 * whole from one report whose `bbActivity` is complete and never summed
 * across hosts. A report that marks it unavailable has zeros there, which
 * are never drawn.
 */
export type BbActivitySource =
  | { kind: "own" }
  | { kind: "host"; hostLabel: string; metrics: Metrics }
  | { kind: "unavailable"; notes: string[] };

export function bbActivitySource(shown: HostReport, reports: readonly HostReport[]): BbActivitySource {
  if (shown.metrics.coverage.bbActivity === "complete") return { kind: "own" };
  const complete = reports
    .filter((report) => report.hostId !== shown.hostId && report.metrics.coverage.bbActivity === "complete")
    .sort((a, b) => Date.parse(b.metrics.generatedAt) - Date.parse(a.metrics.generatedAt));
  const source = complete[0];
  if (source !== undefined) return { kind: "host", hostLabel: source.hostLabel, metrics: source.metrics };
  const notes = [...new Set([shown, ...reports].flatMap((report) => report.metrics.coverageNotes))];
  return { kind: "unavailable", notes };
}
