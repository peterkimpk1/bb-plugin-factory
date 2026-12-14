// What each check-in filter lists on the Runs page. Needs you: open decisions,
// then runs waiting on you, then contributors' pull requests ready for review. Stalled: in-progress tasks with no live thread or
// wake gate for 24 hours, then runs with no new event for 24 hours. Last 24
// hours: runs that started, failed or ended, then task status changes. A task
// row opens the task in BB Tasks; "Open run" opens the run it names.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { dueLabel, taskMovedAt, type CheckInPicks, type RunMove } from "../checkins";
import type { CheckIns, Decision, StatusMove, WatchedTask } from "../contract";
import { ago, duration, plural } from "./format";
import { Icon, type IconName } from "./icon";
import { taskHref } from "./links";
import { EmptyState } from "./parts";
import { RunRow } from "./run-row";

type ViewProps = {
  /** The picks the search left (searchPicks). */
  picks: CheckInPicks;
  checkIns: CheckIns;
  now: number;
  /** A search is on, so an empty list means nothing matched. */
  searching: boolean;
  /** Every run on the page, coordinators too, so a row can name the run it links to. */
  titleOf: (rootId: string) => string | null;
  onOpen: (rootId: string) => void;
};

/** Contributors' pull requests ready for your review, which Needs you lists after the runs. */
export type Reviews = { count: number; rows: ReactNode };

export function NeedsYouView({ picks, now, searching, titleOf, onOpen, reviews = { count: 0, rows: null } }: ViewProps & { reviews?: Reviews }) {
  const { decisions, runs } = picks["needs-you"];
  if (decisions.length + runs.length + reviews.count === 0) {
    return searching ? <NoMatch /> : <EmptyState icon="CircleCheck" title="Nothing needs you" />;
  }
  return (
    <div className="space-y-4">
      {decisions.length === 0 ? null : (
        <Section title="Decisions" count={decisions.length}>
          {decisions.map((decision) => (
            <DecisionRow key={decision.key} decision={decision} now={now} titleOf={titleOf} onOpen={onOpen} />
          ))}
        </Section>
      )}
      {runs.length === 0 ? null : (
        <Section title="Runs waiting on you" count={runs.length}>
          {runs.map((run) => (
            <RunRow key={run.rootId} run={run} now={now} onOpen={onOpen} />
          ))}
        </Section>
      )}
      {reviews.count === 0 ? null : (
        <Section title="Pull requests waiting on your review" count={reviews.count}>
          {reviews.rows}
        </Section>
      )}
    </div>
  );
}

export function StalledView({ picks, checkIns, now, searching, titleOf, onOpen }: ViewProps) {
  const { tasks, runs } = picks.stalled;
  if (tasks.length + runs.length === 0) {
    return searching ? (
      <NoMatch />
    ) : (
      <EmptyState icon="CircleCheck" title="Nothing has stalled">
        In-progress work with no live thread and no wake gate for 24 hours shows here.
      </EmptyState>
    );
  }
  return (
    <div className="space-y-4">
      {tasks.length === 0 ? null : (
        <Section title="Tasks in progress" count={tasks.length} note={gatesNote(checkIns, now)}>
          {tasks.map((task) => (
            <TaskRow
              key={task.key}
              icon="Clock"
              taskKey={task.key}
              title={task.title}
              line={stalledTaskLine(task, now)}
              runRootId={task.runRootId}
              titleOf={titleOf}
              onOpen={onOpen}
            />
          ))}
        </Section>
      )}
      {runs.length === 0 ? null : (
        <Section title="Runs" count={runs.length}>
          {runs.map((run) => (
            <RunRow key={run.rootId} run={run} now={now} note={`No event for ${duration(now - run.lastEventAt)}`} onOpen={onOpen} />
          ))}
        </Section>
      )}
    </div>
  );
}

export function LastDayView({ picks, now, searching, titleOf, onOpen }: ViewProps) {
  const { runs, tasks } = picks["last-24-hours"];
  if (runs.length + tasks.length === 0) {
    return searching ? (
      <NoMatch />
    ) : (
      <EmptyState icon="History" title="Nothing moved in the last 24 hours">
        {STATUS_SCOPE}
      </EmptyState>
    );
  }
  return (
    <div className="space-y-4">
      {runs.length === 0 ? null : (
        <Section title="Runs" count={runs.length}>
          {runs.map((moved) => (
            // A run that is failed now says when in its status line.
            <RunRow
              key={moved.run.rootId}
              run={moved.run}
              now={now}
              note={movesLine(moved.run.status === "failed" ? moved.moves.filter((move) => move.kind !== "failed") : moved.moves, now) || null}
              onOpen={onOpen}
            />
          ))}
        </Section>
      )}
      {tasks.length === 0 ? null : (
        <Section title="Task status changes" count={tasks.length}>
          {tasks.map((move) => (
            <TaskRow
              key={move.key}
              icon="History"
              taskKey={move.key}
              title={move.title}
              line={statusMoveLine(move, now)}
              runRootId={move.runRootId}
              titleOf={titleOf}
              onOpen={onOpen}
            />
          ))}
        </Section>
      )}
      <p className="text-xs text-muted-foreground">{STATUS_SCOPE}</p>
    </div>
  );
}

/** BB Tasks cannot list tasks changed since a time, so only the tasks the service reads are covered. */
const STATUS_SCOPE =
  "Task status changes cover only the tasks Factory reads: open decisions and approvals, blocked and in-progress tasks, and tasks named by threads active in the last 3 days.";

/** Stalled's note on wake gates: how old the automations list is, or that it was not read. */
function gatesNote(checkIns: CheckIns, now: number): string | null {
  if (!checkIns.gatesKnown) return "Automations were not read, so a task waiting on a wake gate can show here.";
  return checkIns.gatesCheckedAt === null ? null : `Wake gates checked ${ago(checkIns.gatesCheckedAt, now)}`;
}

const MOVE_LABELS: Record<RunMove["kind"], string> = { started: "Started", failed: "Failed", merged: "Merged", closed: "Closed", ended: "Ended", abandoned: "Abandoned" };

/** "Started 5 h ago, merged (time not reported, PR updated 1 h ago)". */
export function movesLine(moves: readonly RunMove[], now: number): string {
  return [...moves]
    .sort((left, right) => left.at - right.at)
    .map((move, index) => {
      const label = index === 0 ? MOVE_LABELS[move.kind] : MOVE_LABELS[move.kind].toLowerCase();
      return move.exact ? `${label} ${ago(move.at, now)}` : `${label} (time not reported, PR updated ${ago(move.at, now)})`;
    })
    .join(", ");
}

/** "Quiet for 3d 2h · 2 threads idle, 1 archived", or "· No thread attached". */
export function stalledTaskLine(task: WatchedTask, now: number): string {
  const archived = task.threads.filter((thread) => thread.archived).length;
  const deleted = task.threads.filter((thread) => thread.deleted).length;
  const idle = task.threads.length - archived - deleted;
  const threads =
    task.threads.length === 0
      ? "No thread attached"
      : [idle === 0 ? null : `${plural(idle, "thread")} idle`, archived === 0 ? null : `${archived} archived`, deleted === 0 ? null : `${deleted} deleted`].filter(Boolean).join(", ");
  return `Quiet for ${duration(now - taskMovedAt(task))} · ${threads}`;
}

/** "Moved to In review by Merge desk · 3 h ago · 2 changes", or "Moved to In Progress, dispatched to Builder · …". */
export function statusMoveLine(move: StatusMove, now: number): string {
  const moved = move.by !== null ? `Moved to ${move.to} by ${move.by}` : move.dispatchedTo !== null ? `Moved to ${move.to}, dispatched to ${move.dispatchedTo}` : `Moved to ${move.to}`;
  return [moved, ago(move.at, now), move.changes > 1 ? `${move.changes} changes` : null].filter(Boolean).join(" · ");
}

function DecisionRow({ decision, now, titleOf, onOpen }: { decision: Decision; now: number; titleOf: ViewProps["titleOf"]; onOpen: ViewProps["onOpen"] }) {
  const due = dueLabel(decision.dueDate, now);
  const labels = decision.labels.length === 0 ? null : decision.labels.map((label, index) => (index === 0 ? label[0]!.toUpperCase() + label.slice(1) : label)).join(" and ");
  return (
    <TaskRow
      icon="Hand"
      iconClass="text-amber-600 dark:text-amber-400"
      taskKey={decision.key}
      title={decision.title}
      line={
        <>
          {due === null ? (
            "No due date"
          ) : (
            <span className={cn(due.overdue ? "text-red-700 dark:text-red-300" : due.today ? "text-amber-700 dark:text-amber-300" : null)}>{due.text}</span>
          )}
          {labels === null ? null : ` · ${labels}`}
        </>
      }
      runRootId={decision.runRootId}
      titleOf={titleOf}
      onOpen={onOpen}
    />
  );
}

/**
 * A task as a row: the whole row opens it in BB Tasks, through a link that
 * stretches over the row, and "Open run" sits above that link.
 */
function TaskRow({
  icon,
  iconClass,
  taskKey,
  title,
  line,
  runRootId,
  titleOf,
  onOpen,
}: {
  icon: IconName;
  iconClass?: string;
  taskKey: string;
  title: string;
  line: ReactNode;
  runRootId: string | null;
  titleOf: ViewProps["titleOf"];
  onOpen: ViewProps["onOpen"];
}) {
  const href = taskHref(taskKey);
  const label = (
    <>
      <span className="mr-2 font-mono text-xs text-muted-foreground">{taskKey}</span>
      {title}
    </>
  );
  const runTitle = runRootId === null ? null : titleOf(runRootId);
  return (
    <li className="relative grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 py-2.5 pl-3 pr-3 hover:bg-state-hover has-[a:focus-visible]:bg-state-hover">
      <Icon name={icon} className={cn("size-4 shrink-0 text-muted-foreground", iconClass)} aria-hidden />
      <span className="min-w-0">
        {href === null ? (
          <span className="block truncate text-sm font-medium">{label}</span>
        ) : (
          <a href={href} target="_top" title={`Open ${taskKey} in Tasks`} className="block truncate text-sm font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none">
            {label}
          </a>
        )}
        <span className="block truncate text-xs text-muted-foreground">{line}</span>
      </span>
      {runRootId === null ? (
        <span />
      ) : (
        <button
          type="button"
          onClick={() => onOpen(runRootId)}
          title={runTitle === null ? "Open the run" : `Open the run: ${runTitle}`}
          className="relative z-10 inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border px-1.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Open run
          <Icon name="ChevronRight" className="size-3" aria-hidden />
        </button>
      )}
    </li>
  );
}

function Section({ title, count, note = null, children }: { title: string; count: number; note?: string | null; children: ReactNode }) {
  return (
    <section className="space-y-1.5" aria-label={title}>
      <h2 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
        {title}
        <span className="font-mono tabular-nums">{count}</span>
      </h2>
      {note === null ? null : <p className="text-xs text-muted-foreground">{note}</p>}
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">{children}</ul>
    </section>
  );
}

function NoMatch() {
  return <EmptyState icon="SearchX" title="Nothing matches the search" />;
}
