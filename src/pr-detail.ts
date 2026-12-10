// A contributor's GitHub-only pull request in detail (NM-3732): what the
// background pass reads about one open pull request no run on this BB made,
// and the page's view of it. GitHub's reply is untrusted text. From a
// verification receipt comment only the status word and hex digests are kept;
// from a description or comment only images on GitHub's attachment hosts, with
// clipped, redacted alt text; from a check only its name, state and an https
// link. A contributor's receipt is information they produced on their own
// machine. The owner's qualification is a separate receipt at the exact head
// that the owner's merge queue makes from GitHub, reusing none of theirs.
// No JSX here, so node:test runs it.
import type { ContributorPrView, ContributorsView, GithubPr, PrCheck, PrDetail, PrDetailRead, PrReceipt } from "./contract";
import { isOpenPr } from "./contributors";
import { GITHUB_FAILURES, type GithubFailure } from "./github-failures";
import { redact } from "./redact";

/** Checks read per head commit, and the latest comments read per pull request: one reply stays far inside the worker's output cap. */
export const DETAIL_CHECKS = 50;
export const DETAIL_COMMENTS = 30;
export const RECEIPTS_MAX = 8;
export const SCREENSHOTS_MAX = 12;
/** Pull requests whose detail one GitHub round reads, most recently updated first. */
export const DETAIL_PRS_MAX = 20;
export const SHA_PATTERN = /^[0-9a-f]{40}$/;
/** The first line of a comment `npm run verify:attach-pr` publishes. */
export const RECEIPT_MARKER = "<!-- npi-verification-receipt -->";
const DIGEST = /^[0-9a-f]{64}$/;
const STATUS = /^[a-z][a-z-]{0,31}$/;
const URL_MAX = 2000;

/** What the background pass stored for one pull request: its last good read, and whether the latest read failed. */
export type PrDetailEntry = { readAt: number | null; detail: PrDetailRead | null; failure: GithubFailure | null };

/** Untrusted text as a page may show it: one line, no control or direction characters, credentials cut, at most `max` characters. */
export function tidyText(text: string, max: number): string {
  const flat = text
    .slice(0, URL_MAX)
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const safe = redact(flat);
  return safe.length <= max ? safe : `${safe.slice(0, max - 1)}…`;
}

/** An https URL with no credentials or port, as a link target; null for anything else. */
export function linkHref(url: string | null | undefined): string | null {
  if (typeof url !== "string" || url.length > URL_MAX) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;
  return parsed.href;
}

const IMAGE_HOSTS = new Set(["user-images.githubusercontent.com", "private-user-images.githubusercontent.com"]);
/** An image on GitHub's attachment hosts; null for any other host, scheme or github.com path. */
export function imageHref(url: string): string | null {
  const href = linkHref(url);
  if (href === null) return null;
  const { hostname, pathname } = new URL(href);
  if (IMAGE_HOSTS.has(hostname)) return href;
  if (hostname === "github.com" && (/^\/user-attachments\/assets\/[^/]+$/.test(pathname) || /^\/[^/]+\/[^/]+\/assets\/\d+\/[^/]+$/.test(pathname))) return href;
  return null;
}

/**
 * The receipt a comment publishes, or null when it carries no receipt marker.
 * It reads the summary lines `verify:attach-pr` writes; a marker without a
 * well-formed status, verified head and receipt digest is unreadable.
 */
export function parseReceiptComment(body: string): Omit<PrReceipt, "url" | "author" | "authorIsBot" | "at" | "source" | "head"> | null {
  if (!body.includes(RECEIPT_MARKER)) return null;
  const line = (label: string, pattern: RegExp) => {
    const value = new RegExp(`^- ${label}: ${pattern.source}\\s*$`, "m").exec(body)?.[1];
    return value ?? null;
  };
  const status = line("Status", /\*\*([^*\n]{1,40})\*\*/);
  const headSha = line("Verified HEAD", /`([^`\n]{1,80})`/);
  const receiptSha256 = line("Receipt", /`([^`\n]{1,100})`/);
  const publicReceiptSha256 = line("Public receipt", /`([^`\n]{1,100})`/);
  const parsed = {
    status: status !== null && STATUS.test(status) ? status : null,
    headSha: headSha !== null && SHA_PATTERN.test(headSha) ? headSha : null,
    receiptSha256: receiptSha256 !== null && DIGEST.test(receiptSha256) ? receiptSha256 : null,
    publicReceiptSha256: publicReceiptSha256 !== null && DIGEST.test(publicReceiptSha256) ? publicReceiptSha256 : null,
  };
  return { readable: parsed.status !== null && parsed.headSha !== null && parsed.receiptSha256 !== null, ...parsed };
}

const MARKDOWN_IMAGE = /!\[([^\]\n]{0,500})\]\(\s*<?([^\s)<>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const HTML_IMAGE = /<img\b[^>]{0,2000}>/gi;
const attribute = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((value) => value !== undefined) ?? null;

/** The images a description or comment attaches, in order, each once: Markdown and HTML, outside code fences, on GitHub's attachment hosts. */
export function screenshotsIn(body: string): { url: string; alt: string }[] {
  const text = body.replace(/```[\s\S]*?(?:```|$)/g, "");
  const found: { index: number; url: string; alt: string }[] = [];
  for (const match of text.matchAll(MARKDOWN_IMAGE)) found.push({ index: match.index, url: match[2] ?? "", alt: match[1] ?? "" });
  for (const match of text.matchAll(HTML_IMAGE)) found.push({ index: match.index, url: attribute(match[0], "src") ?? "", alt: attribute(match[0], "alt") ?? "" });
  const seen = new Set<string>();
  const shots: { url: string; alt: string }[] = [];
  for (const entry of found.sort((left, right) => left.index - right.index)) {
    const url = imageHref(entry.url);
    if (url === null || seen.has(url)) continue;
    seen.add(url);
    shots.push({ url, alt: tidyText(entry.alt, 120) });
  }
  return shots;
}

/** A check run's conclusion (or PENDING while it runs) or a commit status's state, as an outcome. */
export function checkOutcome(state: string): PrCheck["outcome"] {
  switch (state) {
    case "SUCCESS":
      return "passing";
    case "FAILURE":
    case "ERROR":
    case "TIMED_OUT":
    case "CANCELLED":
    case "ACTION_REQUIRED":
    case "STARTUP_FAILURE":
      return "failing";
    case "NEUTRAL":
    case "STALE":
      return "neutral";
    case "SKIPPED":
      return "skipped";
    default:
      return "pending";
  }
}

const OUTCOME_ORDER: PrCheck["outcome"][] = ["failing", "pending", "passing", "neutral", "skipped"];
/** Failing first, then running, passing, neutral and skipped; by name within each. */
export function compareChecks(left: PrCheck, right: PrCheck): number {
  return OUTCOME_ORDER.indexOf(left.outcome) - OUTCOME_ORDER.indexOf(right.outcome) || left.name.localeCompare(right.name);
}

const OUTCOME_WORDS: Record<PrCheck["outcome"], string> = { failing: "failing", pending: "running", passing: "passing", neutral: "neutral", skipped: "skipped" };
/** "1 failing · 2 running · 3 passing". */
export function checkSummary(checks: readonly PrCheck[]): string {
  if (checks.length === 0) return "No hosted checks";
  return OUTCOME_ORDER.map((outcome) => [outcome, checks.filter((check) => check.outcome === outcome).length] as const)
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${count} ${OUTCOME_WORDS[outcome]}`)
    .join(" · ");
}

export const shortSha = (sha: string | null): string | null => (sha === null ? null : sha.slice(0, 7));

/** The pull requests whose detail a round reads: open, by a contributor, made by no run on this BB; most recently updated first. */
export function detailCandidates<T extends Pick<GithubPr, "url" | "state" | "author" | "updatedAt">>(prs: readonly T[], input: { owners: readonly string[]; runOfPr: ReadonlyMap<string, string>; limit: number }): T[] {
  const owners = new Set(input.owners);
  return prs
    .filter((pr) => isOpenPr(pr) && !owners.has(pr.author) && !input.runOfPr.has(pr.url))
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, input.limit);
}

/** One contributor's pull request as its page shows it, from the Contributors view and the stored detail. Reads nothing. */
export function buildContributorPr(input: { now: number; contributors: ContributorsView; details: ReadonlyMap<string, PrDetailEntry>; personId: string; repo: string; number: number }): ContributorPrView {
  const { contributors } = input;
  const found = contributors.people.find((entry) => entry.id === input.personId) ?? null;
  const pr = found?.prs.find((entry) => entry.repo === input.repo.toLowerCase() && entry.number === input.number) ?? null;
  const { state, readAt, reason } = contributors.github;
  const base = {
    now: input.now,
    github: { state, readAt, reason },
    person: found === null ? null : { id: found.id, name: found.name, githubLogin: found.githubLogin },
    owner: contributors.owner,
  };
  if (pr === null) return { ...base, pr: null, detail: null, detailNote: null };
  const entry = input.details.get(pr.url);
  const detail = entry?.detail != null && entry.readAt !== null ? classify(entry.detail, entry.readAt, pr, contributors.owner.logins) : null;
  return { ...base, pr, detail, detailNote: noteFor(pr, detail, entry?.failure ?? null) };
}

function classify(read: PrDetailRead, readAt: number, pr: GithubPr, ownerLogins: readonly string[]): PrDetail {
  const owners = new Set(ownerLogins);
  const head = pr.headSha ?? read.headSha;
  return {
    ...read,
    readAt,
    receipts: read.receipts.map((receipt) => ({
      ...receipt,
      source: owners.has(receipt.author) ? "owner" : receipt.author === pr.author ? "contributor" : "other",
      head: !receipt.readable || head === null || receipt.headSha === null ? "unknown" : receipt.headSha === head ? "current" : "stale",
    })),
  };
}

function noteFor(pr: GithubPr, detail: PrDetail | null, failure: GithubFailure | null): string | null {
  if (failure !== null) return detail === null ? GITHUB_FAILURES[failure] : `${GITHUB_FAILURES[failure]}. Showing the last good read.`;
  if (detail === null) {
    if (!isOpenPr(pr)) return "Factory reads checks, receipts and screenshots for open pull requests only.";
    if (pr.run !== null) return "A run on this BB made this pull request; its run page has the detail.";
    return `Not read yet. Each GitHub read takes the ${DETAIL_PRS_MAX} most recently updated open pull requests no run here made.`;
  }
  if (!isOpenPr(pr)) return "Read while it was open. Factory reads open pull requests only.";
  if (detail.headSha !== null && pr.headSha !== null && detail.headSha !== pr.headSha) return "A newer commit was pushed after this was read. The checks are for the older head until the next read.";
  return null;
}

/** The contributor's own receipt: for the current head, an older one, only unreadable ones, or none. */
export function contributorReceipt(detail: Pick<PrDetail, "receipts">): { state: "current" | "stale" | "unreadable" | "missing"; receipt: PrReceipt | null } {
  const theirs = detail.receipts.filter((receipt) => receipt.source === "contributor");
  const current = theirs.find((receipt) => receipt.head === "current");
  if (current !== undefined) return { state: "current", receipt: current };
  const older = theirs.find((receipt) => receipt.readable);
  if (older !== undefined) return { state: "stale", receipt: older };
  return theirs.length > 0 ? { state: "unreadable", receipt: theirs[0]! } : { state: "missing", receipt: null };
}

/** Your qualification: your receipt at the current head (satisfied or not), one for an older head, or none. A contributor's receipt never counts. */
export function ownerQualification(detail: Pick<PrDetail, "receipts">): { state: "qualified" | "not_satisfied" | "stale" | "none"; receipt: PrReceipt | null } {
  const yours = detail.receipts.filter((receipt) => receipt.source === "owner" && receipt.readable);
  const current = yours.find((receipt) => receipt.head === "current");
  if (current !== undefined) return { state: current.status === "satisfied" ? "qualified" : "not_satisfied", receipt: current };
  const older = yours[0];
  return older === undefined ? { state: "none", receipt: null } : { state: "stale", receipt: older };
}
