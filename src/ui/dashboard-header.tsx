// The Dashboard's header (NM-3873): two lines. The first is where you are,
// "<project> › Dashboard", with the date range and an info button on the
// right; the second is the tabs. When the report last ran, Refresh, the
// machine and project pickers, Charts or Tables and every note about the
// numbers sit behind the info button, which shows a dot while a note warns.
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { CommandState, DashboardView } from "../contract";
import { notesWarn, type Note } from "./dashboard-notes";
import { ViewToggle, type View } from "./dashboard-parts";
import { ago } from "./format";
import { Icon, type IconName } from "./icon";
import { Listbox } from "./parts";

export type DashboardTab = "productivity" | "spending" | "scorers";
const TABS: { value: DashboardTab; label: string }[] = [
  { value: "productivity", label: "Productivity" },
  { value: "spending", label: "Spending" },
  { value: "scorers", label: "Scorers" },
];

export function DashboardHeader({
  data,
  state,
  now,
  tab,
  onTab,
  range,
  info,
}: {
  data: DashboardView;
  state: CommandState | null;
  now: number;
  tab: DashboardTab;
  onTab: (tab: DashboardTab) => void;
  /** The date range picker, when the project has a metrics command. */
  range: ReactNode;
  info: InfoProps;
}) {
  const project = data.projects.find((entry) => entry.id === data.projectId);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          {project === undefined ? null : (
            <>
              <span className="truncate text-muted-foreground">{project.name}</span>
              <Icon name="ChevronRight" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </>
          )}
          <h1 className="shrink-0 font-medium">Dashboard</h1>
        </nav>
        {range}
        <InfoButton data={data} state={state} now={now} {...info} />
      </div>
      <div role="tablist" aria-label="Dashboard" className="flex flex-wrap items-center gap-2">
        {TABS.map((entry) => (
          <button
            key={entry.value}
            type="button"
            role="tab"
            aria-selected={tab === entry.value}
            onClick={() => onTab(entry.value)}
            className={cn(
              "h-8 cursor-pointer rounded-md border px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              tab === entry.value ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground",
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>
    </div>
  );
}

type InfoProps = {
  notes: readonly Note[];
  busy: boolean;
  /** " · runs hourly" when the shown result runs again on its own; "" when only Refresh runs it. */
  schedule: string;
  view: View;
  onView: (view: View) => void;
  onHost: (hostId: string) => void;
  onProject: (projectId: string) => void;
  onRefresh: () => void;
};

const TONE: Record<Note["tone"], { icon: IconName; className: string }> = {
  error: { icon: "TriangleAlert", className: "text-destructive" },
  warn: { icon: "TriangleAlert", className: "text-amber-700 dark:text-amber-300" },
  info: { icon: "Info", className: "text-muted-foreground" },
};

function InfoButton({ data, state, now, ...info }: InfoProps & { data: DashboardView; state: CommandState | null; now: number }) {
  const [open, setOpen] = useState(false);
  const warn = notesWarn(info.notes);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={warn ? "About these numbers (has warnings)" : "About these numbers"}
        className="relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active"
      >
        <Icon name="Info" className="size-4" aria-hidden />
        {warn ? <span className="absolute right-1 top-1 size-1.5 rounded-full bg-amber-500" aria-hidden /> : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(26rem,calc(100vw-2rem))] p-0" aria-label="About these numbers">
        <DashboardInfo data={data} state={state} now={now} {...info} />
      </PopoverContent>
    </Popover>
  );
}

/** What the info button opens; exported so node:test can render it closed-over. */
export function DashboardInfo({ data, state, now, notes, busy, schedule, view, onView, onHost, onProject, onRefresh }: InfoProps & { data: DashboardView; state: CommandState | null; now: number }) {
  return (
    <div className="divide-y divide-border text-sm">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {data.command === null ? "No metrics command set" : state?.ranAt == null ? "Not run yet" : `Ran ${ago(state.ranAt, now)} on ${state.hostLabel}${schedule}`}
        </span>
        <Button size="sm" variant="outline" disabled={data.command === null || busy} onClick={onRefresh}>
          <Icon name="RefreshCw" className={cn(busy ? "animate-spin" : null)} aria-hidden />
          {busy ? "Refreshing" : "Refresh"}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
        <ViewToggle view={view} onChange={onView} />
        {data.hosts.length > 1 ? (
          <Listbox label="Machine" icon="Monitor" value={state?.hostId ?? ""} options={data.hosts.map((entry) => ({ value: entry.hostId, label: entry.hostLabel }))} onChange={onHost} />
        ) : null}
        {data.projects.length > 1 ? (
          <Listbox
            label="Project"
            icon="FolderGit2"
            value={data.projectId ?? ""}
            options={data.projects.map((project) => ({ value: project.id, label: project.name, hint: project.configured ? undefined : "No metrics command set" }))}
            onChange={onProject}
          />
        ) : null}
      </div>
      <ul className="max-h-72 space-y-2 overflow-y-auto px-3 py-2.5">
        {notes.map((note) => (
          <li key={note.text} className={cn("flex items-start gap-2 text-xs", note.tone === "info" ? "text-muted-foreground" : null)}>
            <Icon name={TONE[note.tone].icon} className={cn("mt-px size-3.5 shrink-0", TONE[note.tone].className)} aria-hidden />
            <span className="min-w-0 break-words">{note.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
