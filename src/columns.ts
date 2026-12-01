// Which timeline column a turn belongs in: Lead, Build, Review, or Qualify and
// merge.
//
// BB records no seat for a dispatch yet (epic AE, AE-7, will). Until it does,
// the column is inferred here and nowhere else, so AE-7 can replace this one
// function. Verification commands always go in Qualify and merge; they don't
// come through here.
import type { Column } from "./model";

export type SeatFacts = {
  /** Depth below the run root: 0 for the root. */
  depth: number;
  title: string;
  /** Labels on the thread's task (the task key in its title), lowercased. */
  taskLabels: readonly string[];
  /** The thread's Trail step when the turn started, if it has a trail. */
  trailStep: string | null;
};

const QUALIFY_WORDS = /\b(merge|merging|merged|qualify|qualification|deploy|deploying|rebase|merge queue|merge train)\b/i;
const REVIEW_WORDS = /\b(review|reviewer|reviews|reviewing|audit|qa|second look)\b/i;
const LEAD_WORDS = /\b(coordinate|coordinator|coordinating|lead|dispatch|plan|planning|triage|epic)\b/i;

const QUALIFY_LABEL = /^(lane:)?(merge|merge-queue|qualify|deploy)$/;
const REVIEW_LABEL = /^(lane:)?(review|qa|audit)$/;

const REVIEW_STEP = /\breview/i;
const QUALIFY_STEP = /\b(verify|qualify|ship|merge|land|deploy|record)/i;
const BUILD_STEP = /\b(change|build|implement|fix|edit)/i;

/**
 * First match wins: what the thread's title says it does, then its task's
 * labels, then the Trail step it was on, then its place in the run. The run
 * root leads, and so does a child named as a coordinator; every other thread
 * builds. A child's early Trail steps (Understand) are part of its build.
 */
export function columnFor(facts: SeatFacts): Column {
  if (QUALIFY_WORDS.test(facts.title)) return "qualify";
  if (REVIEW_WORDS.test(facts.title)) return "review";
  if (facts.taskLabels.some((label) => QUALIFY_LABEL.test(label))) return "qualify";
  if (facts.taskLabels.some((label) => REVIEW_LABEL.test(label))) return "review";
  const step = facts.trailStep ?? "";
  if (REVIEW_STEP.test(step)) return "review";
  if (QUALIFY_STEP.test(step)) return "qualify";
  if (BUILD_STEP.test(step)) return "build";
  if (facts.depth === 0) return "lead";
  if (LEAD_WORDS.test(facts.title)) return "lead";
  return "build";
}
