// The factory score contract (FV-9, NM-3446, version 1) as the Engineering
// tab reads it (FV-11, NM-3448). `factory:score -- --json` scores every rule
// and re-scores every shipped proposal; the plugin computes nothing. This
// schema is the only place that knows the document's shape: it checks it,
// cuts credentials out of its text and bounds what a page draws. Its output
// has the same shape as its input, so the copy the server stores parses to
// itself.
import { z } from "zod";
import { redact } from "./redact";

/** The example engineering command. `--silent` keeps npm's banner out of stdout. */
export const ENGINEERING_COMMAND_EXAMPLE = "npm run --silent factory:score -- --json";

export const SCORER_STATUSES = ["fired", "quiet", "unavailable"] as const;
export const PROPOSAL_STATUSES = ["open", "moved", "pending_recheck", "failed_recheck"] as const;
/** `fix` ships as a normal pull request; `rule_change` edits rule source, a skill, routing or AGENTS.md and needs the owner's approval. */
export const CHANGE_CLASSES = ["fix", "rule_change"] as const;
export type ScorerStatus = (typeof SCORER_STATUSES)[number];
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export type ChangeClass = (typeof CHANGE_CLASSES)[number];

/** Characters per kind of text, and items per list. A list past its cap keeps the cap and says how many more there were. */
const MAX = { id: 120, name: 200, text: 500, value: 300, item: 200, items: 20, notes: 50, rows: 100, points: 120, fields: 30 } as const;
/** A field name the page may show: no `__proto__`, no paths. */
const FIELD = /^[A-Za-z][A-Za-z0-9]{0,47}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Untrusted text: credentials cut out, then cut to `max` characters. */
function clean(value: string, max: number): string {
  const text = redact(value);
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** At most `cap` items, then one more saying how many were left out. A list already this short is unchanged. */
function bounded<T>(items: T[], cap: number): (T | string)[] {
  return items.length <= cap + 1 ? items : [...items.slice(0, cap), `…and ${items.length - cap} more`];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const text = (max: number) => z.string().transform((value) => clean(value, max));
const optionalText = (max: number) => text(max).nullable().catch(null);
const number = z.number().finite().nullable().catch(null);
const time = z
  .string()
  .max(40)
  .refine((value) => Number.isFinite(Date.parse(value)), "must be an ISO time");
/** Strings only, each cleaned; anything else in the list is dropped. */
const texts = (max: number) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((values) => values.filter((value): value is string => typeof value === "string").map((value) => clean(value, max)));

const windowSchema = z.object({ since: time, until: time, days: z.number().int().nonnegative() }).nullable().catch(null);

/** One value of an evidence row, as FV-9 projects it: text, a count, a flag, null, or a short list. */
export type EvidenceValue = string | number | boolean | null | (string | number)[];
export type EvidenceRow = { kind: string; [field: string]: EvidenceValue };

function evidenceValue(value: unknown): EvidenceValue | undefined {
  if (typeof value === "string") return clean(value, MAX.value);
  if (isNumber(value) || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    const items = value.flatMap((item: unknown): (string | number)[] => (typeof item === "string" ? [clean(item, MAX.item)] : isNumber(item) ? [item] : []));
    return bounded<string | number>(items, MAX.items);
  }
  return undefined;
}

function evidenceRow(value: unknown): EvidenceRow | null {
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  const fields = Object.entries(value)
    .filter(([key]) => key !== "kind" && FIELD.test(key))
    .flatMap(([key, field]) => {
      const shown = evidenceValue(field);
      return shown === undefined ? [] : [[key, shown] as const];
    })
    .slice(0, MAX.fields);
  return { kind: clean(value.kind, 60), ...Object.fromEntries(fields) };
}

const evidenceSchema = z
  .unknown()
  .transform((value) => {
    const rows = (Array.isArray(value) ? value : []).map(evidenceRow).filter((row): row is EvidenceRow => row !== null);
    return { rows: rows.slice(0, MAX.rows), omitted: Math.max(0, rows.length - MAX.rows) };
  });

const metricsSchema = z
  .unknown()
  .transform((value) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.entries(value)
            .filter((entry): entry is [string, number] => FIELD.test(entry[0]) && isNumber(entry[1]))
            .slice(0, MAX.fields),
        )
      : null,
  );

const pointSchema = z.object({ day: z.string().regex(DAY), value: z.number().finite() });
const trendSchema = z
  .object({
    bucket: text(20).catch("day"),
    measure: optionalText(MAX.name),
    points: z
      .array(z.unknown())
      .catch([])
      .transform((points) =>
        points
          .flatMap((point) => {
            const parsed = pointSchema.safeParse(point);
            return parsed.success ? [parsed.data] : [];
          })
          .slice(-MAX.points),
      ),
  })
  .catch({ bucket: "day", measure: null, points: [] });

const scorerSchema = z
  .object({
    id: text(MAX.id),
    name: text(MAX.name),
    signal: text(MAX.text).catch(""),
    scope: text(40).catch(""),
    scorer: text(60).catch(""),
    source: text(MAX.value).catch(""),
    window: windowSchema,
    threshold: z.object({ metric: text(MAX.id), op: text(8), value: z.number().finite() }).nullable().catch(null),
    allowedChangeClass: z.enum(CHANGE_CLASSES).nullable().catch(null),
    allowedChanges: texts(60).transform((values) => bounded(values, MAX.items)),
    successMeasure: z
      .object({ metric: text(MAX.id), direction: text(20), targetDelta: z.number().finite(), recheckDays: z.number().int().nonnegative() })
      .nullable()
      .catch(null),
    status: z.enum(SCORER_STATUSES),
    currentValue: number,
    metrics: metricsSchema,
    trend: trendSchema,
    evidence: evidenceSchema,
    notes: texts(MAX.text),
  })
  .transform(({ evidence, notes, ...scorer }) => ({
    ...scorer,
    evidence: evidence.rows,
    // What was cut is said first, so the notes' own cap never drops it.
    notes: bounded(evidence.omitted > 0 ? [`${evidence.omitted} more evidence rows were left out.`, ...notes] : notes, MAX.notes),
  }));

const proposalSchema = z.object({
  id: text(MAX.id),
  ruleId: text(MAX.id),
  title: optionalText(MAX.name),
  task: optionalText(MAX.id),
  pullRequest: z.union([z.number().int().positive(), text(MAX.value)]).nullable().catch(null),
  metric: optionalText(MAX.id),
  before: number,
  after: number,
  targetDelta: number,
  shippedAt: time.nullable().catch(null),
  recheckBy: time.nullable().catch(null),
  status: z.enum(PROPOSAL_STATUSES),
  evidence: z
    .object({ ruleStatus: z.enum(SCORER_STATUSES).nullable().catch(null), delta: number, reason: text(MAX.text).catch("") })
    .catch({ ruleStatus: null, delta: null, reason: "" }),
});

const coverageSchema = z
  .object({
    rules: z.number().int().nonnegative().nullable().catch(null),
    /** Each input's status: `complete`, `unavailable` or `not-requested`. */
    inputs: z.unknown().transform((value) =>
      isRecord(value)
        ? Object.fromEntries(
            Object.entries(value)
              .filter((entry): entry is [string, string] => FIELD.test(entry[0]) && typeof entry[1] === "string")
              .slice(0, MAX.fields)
              .map(([key, status]) => [key, clean(status, 40)]),
          )
        : {},
    ),
    notes: texts(MAX.text).transform((values) => bounded(values, MAX.notes)),
  })
  .catch({ rules: null, inputs: {}, notes: [] });

export const engineeringSchema = z
  .object({
    version: z.literal(1),
    generatedAt: time,
    window: windowSchema,
    firedCount: z.number().int().nonnegative().nullable().catch(null),
    scorers: z.array(scorerSchema),
    proposals: z.array(proposalSchema),
    coverage: coverageSchema,
  })
  .superRefine((report, context) => {
    for (const [key, noun] of [["scorers", "scorer"], ["proposals", "proposal"]] as const) {
      const seen = new Set<string>();
      report[key].forEach((entry, index) => {
        if (seen.has(entry.id)) context.addIssue({ code: "custom", path: [key, index, "id"], message: `${noun} ${entry.id} appears twice` });
        seen.add(entry.id);
      });
    }
  });

export type EngineeringReport = z.infer<typeof engineeringSchema>;
export type Scorer = EngineeringReport["scorers"][number];
export type Proposal = EngineeringReport["proposals"][number];
export type EngineeringParse = { ok: true; report: EngineeringReport } | { ok: false; error: string };

/** The command's stdout as a factory score report. It must be one JSON document. */
export function parseEngineering(stdout: string): EngineeringParse {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    // `npm run` without --silent prints "> package@version script" lines first.
    if (/^\s*> \S+@\S* /.test(stdout)) {
      return {
        ok: false,
        error: `The engineering command did not print one JSON document: its output starts with npm's banner. Run it with --silent, as in ${ENGINEERING_COMMAND_EXAMPLE}.`,
      };
    }
    if (/^\s*Factory score at /.test(stdout)) {
      return { ok: false, error: `The engineering command printed factory:score's text report. Add --json, as in ${ENGINEERING_COMMAND_EXAMPLE}.` };
    }
    return { ok: false, error: "The engineering command did not print one JSON document." };
  }
  const parsed = engineeringSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? "" : ` at ${issue.path.join(".") || "the top level"}`;
    return { ok: false, error: `The factory score JSON does not match contract version 1${where}: ${issue?.message ?? "invalid"}.` };
  }
  return { ok: true, report: parsed.data };
}

/** Proposals not shipped yet, and shipped ones at any stage of their re-check, each in the report's order. */
export function splitProposals(proposals: readonly Proposal[]): { open: Proposal[]; shipped: Proposal[] } {
  return { open: proposals.filter((entry) => entry.status === "open"), shipped: proposals.filter((entry) => entry.status !== "open") };
}
