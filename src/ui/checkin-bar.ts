// The Runs page's check-in filter: All, Needs you, Stalled and Last 24 hours,
// as the page's own filter chips, each with its count. One is on at a time;
// the page keeps it in the path (runs/needs-you), so a filter can be
// bookmarked. No JSX here, so node:test renders it directly.
import { createElement } from "react";
import { CHECK_INS, CHECK_IN_HINTS, CHECK_IN_LABELS, type CheckIn } from "../checkins";

/** A filter chip's classes: filled while on; tinted amber while off when it holds something that needs you. */
export function chipClass(active: boolean, attention = false): string {
  const tone = active
    ? "border-foreground bg-foreground text-background"
    : attention
      ? "border-amber-500/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-200"
      : "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground";
  return `inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${tone}`;
}

export type CheckInBarProps = {
  value: CheckIn;
  counts: Readonly<Record<CheckIn, number>>;
  onChange: (next: CheckIn) => void;
};

export function CheckInBar({ value, counts, onChange }: CheckInBarProps) {
  return createElement(
    "div",
    { role: "group", "aria-label": "Check-ins", className: "flex flex-wrap items-center gap-2" },
    CHECK_INS.map((entry) =>
      createElement(
        "button",
        {
          key: entry,
          type: "button",
          "aria-pressed": entry === value,
          title: CHECK_IN_HINTS[entry],
          "data-check-in": entry,
          className: chipClass(entry === value, entry === "needs-you" && counts[entry] > 0),
          onClick: () => {
            if (entry !== value) onChange(entry);
          },
        },
        CHECK_IN_LABELS[entry],
        createElement("span", { className: "font-mono text-xs tabular-nums opacity-70" }, String(counts[entry])),
      ),
    ),
  );
}
