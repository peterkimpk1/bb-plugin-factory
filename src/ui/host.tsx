// What the pages need from their surroundings. In BB, app.tsx supplies the
// plugin RPC, realtime signals, navigation and BB's thread send. The demo
// supplies the same from a synthetic fixture, so it renders these same pages.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { CheckIns, ContributorPrView, ContributorsView, DashboardView, EngineeringView, RunDetail, RunSummary, SourceHealth } from "../contract";
import type { SendMessage } from "./composer";
import { failRead, openRead, settleRead, type ReadState } from "./reads";
import type { Route } from "./routes";

export { parseRoute, rememberRunsView, routePath, runsRoute, type Route } from "./routes";

export type FactoryHost = {
  runsList(): Promise<{ now: number; runs: RunSummary[]; sources: SourceHealth; checkIns: CheckIns }>;
  /**
   * One span of a run: the latest when `until` is null. `threadId` is listed
   * even when quiet in the span, and its conversation comes with the page:
   * the latest rows, or those before `before`.
   */
  runDetail(rootId: string, view: { until: number | null; threadId: string | null; before: number | null }): Promise<RunDetail | null>;
  /** Contributors: people with their Discord requests, issues and pull requests, as the background reads left them. */
  contributorsList(): Promise<ContributorsView>;
  /** One contributor's pull request with its head checks, receipts and screenshots, as the background reads left them. */
  contributorPr(input: { personId: string; repo: string; number: number }): Promise<ContributorPrView>;
  /** The metrics result for a date range key (src/range.ts); a range with no result yet starts its run. */
  dashboardGet(projectId: string | null, range: string): Promise<DashboardView>;
  dashboardRefresh(projectId: string, range: string): Promise<DashboardView>;
  /** Engineering: the project's factory score report on each machine, as the last engineering command left it. */
  engineeringGet(projectId: string | null): Promise<EngineeringView>;
  /** Starts the engineering command and returns at once. */
  engineeringRefresh(projectId: string): Promise<EngineeringView>;
  /** Calls `handler` whenever the index or a command result changes. */
  useChanged(handler: () => void): void;
  /**
   * Sends what a person typed in the message box to one thread, as their
   * message. The only send in the plugin; only the composer calls it.
   */
  sendMessage: SendMessage;
  go(route: Route): void;
  openUrl(url: string): void;
  /** Opens the thread in BB's full thread view. */
  openThread(threadId: string): void;
};

const HostContext = createContext<FactoryHost | null>(null);
export const HostProvider = HostContext.Provider;

export function useHost(): FactoryHost {
  const host = useContext(HostContext);
  if (host === null) throw new Error("Factory pages need a HostProvider.");
  return host;
}

/**
 * One read, kept for this viewer (reads.ts). A page seen before paints its
 * last answer at once and asks the server again; it asks again whenever the
 * server signals a change. An answer that would change nothing on screen
 * changes nothing, and the last good data stays through a failed refetch.
 * `key` names the read: the same key is the same question to the server.
 */
export function useLoad<T>(key: string, load: () => Promise<T>): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const host = useHost();
  const [state, setState] = useState<ReadState<T>>(() => openRead<T>(key, null));
  let shown = state;
  if (state.key !== key) {
    shown = openRead(key, state);
    setState(shown);
  }
  const keyRef = useRef(key);
  keyRef.current = key;
  const loadRef = useRef(load);
  loadRef.current = load;
  const latest = useRef(0);
  const reload = useCallback(() => {
    const ticket = ++latest.current;
    const asked = keyRef.current;
    loadRef.current().then(
      (value) => {
        if (ticket === latest.current) setState((previous) => settleRead(previous, asked, value));
      },
      (cause: unknown) => {
        if (ticket === latest.current) setState((previous) => failRead(previous, asked, cause));
      },
    );
  }, []);
  useEffect(reload, [key, reload]);
  host.useChanged(reload);
  return { data: shown.data, error: shown.error, loading: shown.loading, reload };
}

/** Re-renders every `ms` so relative times stay true. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
