// What the pages need from their surroundings. In BB, app.tsx supplies the
// plugin RPC, realtime signals, navigation and BB's thread send. The demo
// supplies the same from a synthetic fixture, so it renders these same pages.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { DashboardView, RunDetail, RunSummary, SourceHealth } from "../contract";
import type { SendMessage } from "./composer";

export type Route = { page: "runs" } | { page: "run"; rootId: string; threadId: string | null } | { page: "dashboard"; projectId: string | null };

export type FactoryHost = {
  runsList(): Promise<{ now: number; runs: RunSummary[]; sources: SourceHealth }>;
  /**
   * One span of a run: the latest when `until` is null. `threadId` is listed
   * even when quiet in the span, and its conversation comes with the page:
   * the latest rows, or those before `before`.
   */
  runDetail(rootId: string, view: { until: number | null; threadId: string | null; before: number | null }): Promise<RunDetail | null>;
  dashboardGet(projectId: string | null): Promise<DashboardView>;
  dashboardRefresh(projectId: string): Promise<DashboardView>;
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

export function parseRoute(subPath: string): Route {
  const parts = subPath.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  if (parts[0] === "dashboard") return { page: "dashboard", projectId: parts[1] ?? null };
  if (parts[0] === "runs" && parts[1] !== undefined && /^thr_[a-z0-9]+$/.test(parts[1])) {
    const threadId = parts[2] !== undefined && /^thr_[a-z0-9]+$/.test(parts[2]) ? parts[2] : null;
    return { page: "run", rootId: parts[1], threadId };
  }
  return { page: "runs" };
}

export function routePath(route: Route): string {
  if (route.page === "dashboard") return route.projectId === null ? "dashboard" : `dashboard/${route.projectId}`;
  if (route.page === "run") return route.threadId === null ? `runs/${route.rootId}` : `runs/${route.rootId}/${route.threadId}`;
  return "";
}

/** One read, refetched when the server signals a change. Keeps the last good data through a failed refetch. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const host = useHost();
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(() => {
    const ticket = ++latest.current;
    setLoading(true);
    loadRef.current().then(
      (value) => {
        if (ticket !== latest.current) return;
        setData(value);
        setError(null);
        setLoading(false);
      },
      (cause: unknown) => {
        if (ticket !== latest.current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      },
    );
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(reload, deps);
  host.useChanged(reload);
  return { data, error, loading, reload };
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
