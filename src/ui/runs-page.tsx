// Runs: one row per run, newest first. Who started it, when, where it runs,
// where it stands, and its pull request.
import { useMemo, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { RUN_STATUS_LABELS, type RunStatus } from "../model";
import type { RunSummary } from "../contract";
import { ago, dateTime, plural } from "./format";
import { useHost, useLoad, useNow } from "./host";
import { Chip, EmptyState, PrChip, Spinner, StarterTile, StatusGlyph, UnavailableNote } from "./parts";

/** Peter's attention first, then the rest in the order a run moves through them. */
const STATUS_ORDER: RunStatus[] = ["waiting", "running", "blocked", "failed", "complete"];

export function RunsPage() {
  const host = useHost();
  const now = useNow();
  const { data, error, loading } = useLoad(() => host.runsList(), []);
  const [mine, setMine] = useState(false);
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [query, setQuery] = useState("");

  const scoped = useMemo(() => (data?.runs ?? []).filter((run) => !mine || run.starter.kind === "peter"), [data, mine]);
  const counts = useMemo(() => {
    const result = new Map<RunStatus, number>(STATUS_ORDER.map((entry) => [entry, 0]));
    for (const run of scoped) result.set(run.status, (result.get(run.status) ?? 0) + 1);
    return result;
  }, [scoped]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return scoped
      .filter((run) => status === null || run.status === status)
      .filter((run) => needle === "" || run.title.toLowerCase().includes(needle) || (run.taskKey ?? "").toLowerCase().includes(needle))
      .sort((left, right) => right.startedAt - left.startedAt);
  }, [scoped, status, query]);

  if (data === undefined) {
    return loading ? <Spinner label="Reading runs" /> : <EmptyState icon="CloudOff" title="Runs could not be read">{error}</EmptyState>;
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FilterChip active={mine} onClick={() => setMine((value) => !value)} title="Runs you started yourself, not through a desk or an automation">
          Mine
        </FilterChip>
        <span className="mx-1 h-5 w-px bg-border" aria-hidden />
        {STATUS_ORDER.filter((entry) => (counts.get(entry) ?? 0) > 0 || entry === status).map((entry) => (
          <FilterChip key={entry} active={status === entry} attention={entry === "waiting"} onClick={() => setStatus((current) => (current === entry ? null : entry))}>
            {entry === "waiting" ? <StatusGlyph status="waiting" className="size-3.5" /> : null}
            {RUN_STATUS_LABELS[entry]}
            <span className="font-mono text-xs opacity-70">{counts.get(entry) ?? 0}</span>
          </FilterChip>
        ))}
        {status !== null || mine ? (
          <button
            type="button"
            className="cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={() => {
              setStatus(null);
              setMine(false);
            }}
          >
            Clear
          </button>
        ) : null}
        <div className="relative ml-auto w-full sm:w-60">
          <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search runs or task keys" aria-label="Search runs" className="h-8 pl-8 text-sm" />
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon="ListFilter" title={scoped.length === 0 ? "No runs yet" : "No runs match"}>
          {scoped.length === 0 ? "Runs appear here as BB threads start." : "Change the filters or the search."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {shown.map((run) => (
            <RunRow key={run.rootId} run={run} now={now} onOpen={() => host.go({ page: "run", rootId: run.rootId, threadId: null })} />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {plural(shown.length, "run")} · {plural(data.sources.threads, "thread")} indexed
          {data.sources.indexedAt === null ? "" : `, updated ${ago(data.sources.indexedAt, now)}`}
        </span>
        {data.sources.pendingThreads > 0 ? <span>Reading {plural(data.sources.pendingThreads, "thread")}…</span> : null}
        <UnavailableNote names={data.sources.unavailable} />
      </div>
    </div>
  );
}

/** A filter toggle. `attention` tints it amber while it is off: runs waiting on Peter. */
function FilterChip({ active, attention = false, onClick, children, title }: { active: boolean; attention?: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active
          ? "border-foreground bg-foreground text-background"
          : attention
            ? "border-amber-500/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-200"
            : "border-border text-muted-foreground hover:bg-state-hover hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function RunRow({ run, now, onOpen }: { run: RunSummary; now: number; onOpen: () => void }) {
  const where = [run.projectName, run.hostLabel].filter((part): part is string => part !== null).join(" · ");
  const second = [run.status === "complete" && run.statusReason === null ? null : run.statusReason, plural(run.threadCount, "agent")].filter(Boolean).join(" · ");
  return (
    <li>
      <button type="button" onClick={onOpen} className="grid w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5 text-left hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none">
        <StatusGlyph status={run.status} />
        <span className="min-w-0">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm font-medium">{run.title}</span>
            {run.taskKey === null || run.title.includes(run.taskKey) ? null : <span className="shrink-0 font-mono text-xs text-muted-foreground">{run.taskKey}</span>}
          </span>
          <span className={cn("block truncate text-xs", run.status === "waiting" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{second}</span>
        </span>
        <span className="flex items-center gap-2">
          {run.pr === null ? null : (
            <span className="hidden sm:inline-flex">
              <PrChip pr={run.pr} />
            </span>
          )}
          {where === "" ? null : (
            <Chip icon="Monitor" title={`Runs in ${where}`} className="hidden md:inline-flex">
              {where}
            </Chip>
          )}
          <StarterTile starter={run.starter} />
          <span className="w-20 text-right text-xs text-muted-foreground" title={`Started ${dateTime(run.startedAt)}`}>
            {ago(run.startedAt, now)}
          </span>
        </span>
      </button>
    </li>
  );
}
