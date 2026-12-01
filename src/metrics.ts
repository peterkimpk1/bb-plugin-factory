// The metrics contract (FV-7, NM-3437, version 1 draft). The dashboard
// computes no metric: it runs the project's metrics command and renders the
// JSON document that command prints. This schema is the only place that
// knows the document's shape. It accepts fields it does not know, so FV-7 can
// add to the draft without breaking the page.
import { z } from "zod";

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
    return { ok: false, error: "The metrics command did not print one JSON document." };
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
