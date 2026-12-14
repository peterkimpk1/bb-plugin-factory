// What the Dashboard says about its own numbers (NM-3873): a failed run, a
// section no machine reported in full, a range the command did not take,
// models without a price, and where the report came from. They sit behind
// the header's info button, which shows a dot while one of them warns, so the
// page itself is the numbers. No JSX here, so node:test runs it directly.
import { sectionReported, type DashboardSources, type HostReport, type Metrics } from "../metrics";
import { listOf, sectionMetrics } from "./dashboard-parts";
import { compactCount, dateTime, modelName } from "./format";

export type Note = { tone: "error" | "warn" | "info"; text: string };

export function reportNotes(input: {
  /** Refresh could not start the command. */
  refreshError: string | null;
  /** The shown machine's last run failed; its last good result is on screen. */
  runError: string | null;
  /** The picked range, when the command sets its own window and so did not take it. */
  rangeNotTaken: string | null;
  command: string | null;
  metrics: Metrics | null;
  sources: DashboardSources | null;
  reports: readonly HostReport[];
}): Note[] {
  const notes: Note[] = [];
  if (input.refreshError !== null) notes.push({ tone: "error", text: `Refresh failed: ${input.refreshError}` });
  if (input.runError !== null) notes.push({ tone: "error", text: `The last run failed (${input.runError}). Showing the last good result.` });
  if (input.rangeNotTaken !== null) {
    notes.push({ tone: "warn", text: `The metrics command sets its own window, so these are its numbers, not ${input.rangeNotTaken.toLowerCase()}. Put {since} and {until} in it to pick a range.` });
  }
  const { metrics, sources } = input;
  if (metrics === null || sources === null) return notes;

  // A section a report marks unavailable holds zeros, which are never drawn; the cards read Unavailable and this says why.
  const jointOnly = sources.bbActivityAndPullRequests.kind === "unavailable" && sources.pullRequests.kind !== "unavailable" && sources.bbActivity.kind !== "unavailable";
  const checks = sources.verification;
  const unavailable = [
    sources.pullRequests.kind === "unavailable" ? { name: "pull requests", notes: sources.pullRequests.notes } : null,
    sources.bbActivity.kind === "unavailable" ? { name: "BB activity", notes: sources.bbActivity.notes } : null,
    jointOnly && sources.bbActivityAndPullRequests.kind === "unavailable" ? { name: "turns per merged PR and the kickoff times", notes: sources.bbActivityAndPullRequests.notes } : null,
    checks.hosts.length === 0 ? { name: "verification", notes: checks.missing.flatMap((entry) => entry.notes) } : null,
  ];
  if (sectionReported("spending", input.reports) || sectionReported("scorers", input.reports)) {
    unavailable.push(
      sources.spending.kind === "unavailable" ? { name: "spending", notes: sources.spending.notes } : null,
      sources.scorers.kind === "unavailable" ? { name: "scorers", notes: sources.scorers.notes } : null,
    );
  }
  const missing = unavailable.filter((entry): entry is { name: string; notes: string[] } => entry !== null);
  if (missing.length > 0) {
    const why = [...new Set(missing.flatMap((entry) => entry.notes))];
    const names = missing.map((entry) => entry.name);
    notes.push({ tone: "warn", text: `No machine reported ${listOf(names)} in full, so ${names.length === 1 ? "it reads" : "they read"} unavailable.${why.length === 0 ? "" : ` ${why.join(" ")}`}` });
  }

  const spending = sectionMetrics(sources.spending, metrics)?.spending ?? null;
  if (spending !== null && spending.pricing.status !== "complete") {
    const models = spending.pricing.unpricedModels.map((model) => modelName(model));
    notes.push({
      tone: "warn",
      text: `${models.length === 0 ? "Some models have" : `${listOf(models)} ${models.length === 1 ? "has" : "have"}`} no list price, so ${compactCount(spending.pricing.unpricedTokens)} tokens are counted but left out of spend.`,
    });
  }
  if (spending !== null) {
    notes.push({ tone: "info", text: `Priced with ${spending.pricingSource || "list prices"}. Plans that bill by subscription charge differently, so this is list-price spend.` });
    for (const note of spending.notes) notes.push({ tone: "info", text: note });
  }
  const from = input.command === null ? `Sample document, contract version ${metrics.version}.` : `From ${input.command}, contract version ${metrics.version}, generated ${dateTime(Date.parse(metrics.generatedAt))}.`;
  const machines = metrics.hosts.length === 0 ? "" : ` Machines: ${metrics.hosts.map((entry) => `${entry.label}${entry.ok ? "" : " (failed)"}`).join(", ")}.`;
  notes.push({ tone: "info", text: from + machines });
  return notes;
}

/** The info button shows a dot while a note is more than information. */
export function notesWarn(notes: readonly Note[]): boolean {
  return notes.some((note) => note.tone !== "info");
}
