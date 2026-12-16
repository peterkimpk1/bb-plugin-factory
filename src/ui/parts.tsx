// Small pieces the three pages share.
import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icon";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { COLUMN_LABELS, type Column, type RunStatus, type Starter } from "../model";
import type { PrRef } from "../contract";
import { initials } from "./format";
import { PrAnchor } from "./links";

export const STATUS_ICON: Record<RunStatus, { name: IconName; className: string; label: string }> = {
  waiting: { name: "Hand", className: "text-amber-600 dark:text-amber-400", label: "Waiting on you" },
  running: { name: "LoaderCircle", className: "text-sky-600 dark:text-sky-400 animate-spin [animation-duration:2.4s]", label: "Running" },
  failed: { name: "CircleX", className: "text-destructive", label: "Failed" },
  blocked: { name: "Ban", className: "text-orange-600 dark:text-orange-400", label: "Blocked" },
  complete: { name: "CircleCheck", className: "text-emerald-600 dark:text-emerald-400", label: "Complete" },
};

export function StatusGlyph({ status, className }: { status: RunStatus; className?: string }) {
  const icon = STATUS_ICON[status];
  return <Icon name={icon.name} aria-label={icon.label} className={cn("size-4 shrink-0", icon.className, className)} />;
}

/** Column colours: one tint per column, used by the header icons, blocks and chips. */
export const COLUMN_STYLE: Record<Column, { icon: IconName; text: string; block: string; strong: string }> = {
  lead: { icon: "Compass", text: "text-violet-700 dark:text-violet-300", block: "bg-violet-500/15 border-violet-500/40", strong: "bg-violet-500/35 border-violet-500/70" },
  build: { icon: "Hammer", text: "text-sky-700 dark:text-sky-300", block: "bg-sky-500/15 border-sky-500/40", strong: "bg-sky-500/35 border-sky-500/70" },
  review: { icon: "ScanEye", text: "text-pink-700 dark:text-pink-300", block: "bg-pink-500/15 border-pink-500/40", strong: "bg-pink-500/35 border-pink-500/70" },
  qualify: { icon: "GitMerge", text: "text-emerald-700 dark:text-emerald-300", block: "bg-emerald-500/15 border-emerald-500/40", strong: "bg-emerald-500/35 border-emerald-500/70" },
};

export function ColumnChip({ column }: { column: Column }) {
  const style = COLUMN_STYLE[column];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs", style.block, style.text)}>
      <Icon name={style.icon} className="size-3" aria-hidden />
      {COLUMN_LABELS[column]}
    </span>
  );
}

const STARTER_ICON: Partial<Record<Starter["kind"], IconName>> = { outside: "Unlink", person: "User", automation: "Clock", thread: "GitBranch", unknown: "CircleHelp" };

/** A 24px tile: a desk's initials, or a glyph for a start outside intake, a person, an automation or a parent thread. */
export function StarterTile({ starter }: { starter: Starter }) {
  const icon = STARTER_ICON[starter.kind];
  const label = starter.kind === "outside" ? "outside intake" : starter.label;
  const said = starter.kind === "outside" ? "Started outside intake" : `Started by ${label}`;
  return (
    <span
      title={said}
      aria-label={said}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-medium text-muted-foreground"
    >
      {icon === undefined ? initials(starter.kind === "desk" ? starter.label.replace(/ desk$/, "") : label) : <Icon name={icon} className="size-3.5" aria-hidden />}
    </span>
  );
}

export function Chip({ icon, children, title, className }: { icon?: IconName; children: ReactNode; title?: string; className?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-6 max-w-56 shrink-0 items-center gap-1 rounded-md border border-border px-1.5 text-xs text-muted-foreground", className)}>
      {icon === undefined ? null : <Icon name={icon} className="size-3.5 shrink-0" aria-hidden />}
      <span className="truncate">{children}</span>
    </span>
  );
}

const PR_STATE: Record<PrRef["state"], string> = { draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" };
export function PrChip({ pr, onPlainClick }: { pr: PrRef; onPlainClick: () => void }) {
  const tone = pr.state === "merged" ? "text-violet-700 dark:text-violet-300" : pr.state === "closed" ? "text-muted-foreground line-through" : "text-foreground";
  return (
    <PrLink pr={pr} onPlainClick={onPlainClick} className="rounded-md hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
      <Chip icon={pr.state === "merged" ? "GitMerge" : "GitPullRequest"} title={`${PR_STATE[pr.state]}${pr.inMergeQueue ? ", in the merge queue" : ""}: ${pr.title}`} className={tone}>
        <span className="font-mono">#{pr.number}</span>
      </Chip>
    </PrLink>
  );
}

/**
 * A pull request as a real link (see links.ts): a plain click does
 * `onPlainClick`, and the browser handles every other click. In BB's desktop
 * app, which has no link menu, a right click opens a small one here.
 */
export function PrLink({ pr, onPlainClick, className, block = false, children }: { pr: PrRef; onPlainClick: () => void; className?: string; block?: boolean; children: ReactNode }) {
  const [menu, setMenu] = useState<string | null>(null);
  const close = () => setMenu(null);
  return (
    <Popover open={menu !== null} onOpenChange={(open) => (open ? null : close())}>
      <PopoverAnchor asChild>
        <span className={block ? "flex w-full min-w-0" : "relative z-10 inline-flex min-w-0"}>
          <PrAnchor url={pr.url} className={cn(block ? "flex w-full min-w-0" : "inline-flex min-w-0", className)} onPlainClick={onPlainClick} onDesktopMenu={setMenu}>
            {children}
          </PrAnchor>
        </span>
      </PopoverAnchor>
      <PopoverContent className="w-44 p-1" role="menu" aria-label={`Pull request #${pr.number}`}>
        <MenuItem
          icon="ExternalLink"
          onSelect={() => {
            window.open(menu!, "_blank", "noopener,noreferrer");
            close();
          }}
        >
          Open in browser
        </MenuItem>
        <MenuItem
          icon="Copy"
          onSelect={() => {
            void navigator.clipboard?.writeText(menu!);
            close();
          }}
        >
          Copy link
        </MenuItem>
      </PopoverContent>
    </Popover>
  );
}

function MenuItem({ icon, onSelect, children }: { icon: IconName; onSelect: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" onClick={onSelect} className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none">
      <Icon name={icon} className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {children}
    </button>
  );
}

/** A pick-one control: its own trigger and a listbox in a popover anchored to it. Never a native select. */
export function Listbox<T extends string>({
  value,
  options,
  onChange,
  label,
  icon,
}: {
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
  label: string;
  icon?: IconName;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={label}
        className="inline-flex h-8 max-w-72 cursor-pointer items-center gap-1.5 rounded-md border border-input px-2.5 text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active"
      >
        {icon === undefined ? null : <Icon name={icon} className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="truncate">{current?.label ?? label}</span>
        <Icon name="ChevronsUpDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent className="w-72 p-1" role="listbox" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="option"
            aria-selected={option.value === value}
            onClick={() => {
              onChange(option.value);
              setOpen(false);
            }}
            className="flex w-full cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
          >
            <Icon name="Check" className={cn("mt-0.5 size-4 shrink-0", option.value === value ? "opacity-100" : "opacity-0")} aria-hidden />
            <span className="min-w-0">
              <span className="block truncate">{option.label}</span>
              {option.hint === undefined ? null : <span className="block truncate text-xs text-muted-foreground">{option.hint}</span>}
            </span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** Underlined tabs, as in BB's own panels. */
export function Tabs<T extends string>({ value, tabs, onChange, className }: { value: T; tabs: { value: T; label: string; count?: number }[]; onChange: (value: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn("flex items-center gap-4 overflow-x-auto whitespace-nowrap border-b border-border [scrollbar-width:none]", className)}>
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={tab.value === value}
          onClick={() => onChange(tab.value)}
          className={cn(
            "-mb-px flex h-9 cursor-pointer items-center gap-1.5 border-b-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            tab.value === value ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {tab.label}
          {tab.count === undefined ? null : <span className="font-mono text-xs text-muted-foreground">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <Icon name={icon} className="size-6 text-muted-foreground" aria-hidden />
      <div className="text-sm font-medium">{title}</div>
      {children === undefined ? null : <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
      <Icon name="LoaderCircle" className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

/** Sources that did not answer, so the reader knows which wait reasons may be missing. */
export function UnavailableNote({ names }: { names: readonly string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <Icon name="CloudOff" className="size-3.5 shrink-0" aria-hidden />
      <span>Not answering: {names.join(", ")}. Waits they explain show as idle.</span>
    </div>
  );
}

/**
 * A per-item notice: a small badge whose popover says what it means and what
 * to do. `warn` tints it amber for something that wants attention.
 */
export function NoticeBadge({ icon, label, warn = false, children }: { icon: IconName; label: string; warn?: boolean; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "relative z-10 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          warn ? "border-amber-500/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-200" : "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground",
        )}
      >
        <Icon name={icon} className="size-3" aria-hidden />
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1.5 p-3 text-xs text-muted-foreground">
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** A source that did not answer, said once over the page it affects. */
export function SourceBanner({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
      <Icon name="CloudOff" className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </div>
  );
}
