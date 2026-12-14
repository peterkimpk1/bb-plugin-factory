// The Runs page's filter chips: one look for Needs you, the statuses and Stalled.

/** A filter chip's classes: filled while on; tinted amber while off when it holds something that needs you. */
export function chipClass(active: boolean, attention = false): string {
  const tone = active
    ? "border-foreground bg-foreground text-background"
    : attention
      ? "border-amber-500/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-200"
      : "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground";
  return `inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${tone}`;
}
