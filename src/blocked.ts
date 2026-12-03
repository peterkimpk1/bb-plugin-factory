// Why a blocked run is blocked: the latest `Blocked:` comment on its task. The
// agents that block work say so in a comment that starts "Blocked:" with the
// reason on the same line; the label alone says nothing about why or since when.

/** The latest `Blocked:` comment on a task: when it was written and its first line, without the prefix. */
export type BlockedNote = { at: number; line: string };

const PREFIX = /^[\s*_]*blocked[\s*_]*:[\s*_]*/i;
const MAX_LINE = 160;

/** The newest comment whose body starts with "Blocked:" (bold or not), or null when none does. */
export function latestBlockedNote(comments: readonly { body: string; createdAt: string }[]): BlockedNote | null {
  let best: BlockedNote | null = null;
  for (const comment of comments) {
    if (!PREFIX.test(comment.body)) continue;
    const at = Date.parse(comment.createdAt);
    if (!Number.isFinite(at) || (best !== null && at <= best.at)) continue;
    const first = comment.body.replace(PREFIX, "").split("\n")[0]!.trim();
    best = { at, line: first.length > MAX_LINE ? `${first.slice(0, MAX_LINE - 1)}…` : first };
  }
  return best;
}
