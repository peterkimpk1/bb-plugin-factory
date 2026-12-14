// The demo: the plugin's own pages (src/ui) on the synthetic world, with
// hash routing in place of BB's navigation and a fake of BB's thread send.
// The send changes nothing: `?send=fail`, `?send=unknown` or `?send=slow` on
// the demo's URL makes it refuse, lose its answer, or answer after 4 seconds.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FactoryPage } from "../src/ui/factory-page";
import { HostProvider, routePath, type FactoryHost } from "../src/ui/host";
import type { SendMessage } from "../src/ui/composer";
import { demoContributorPr, demoContributors, demoDashboard, demoEngineering, demoRunDetail, demoRunsList, markRefreshed, markScored } from "./world";

const listeners = new Set<() => void>();
const emitChanged = () => listeners.forEach((listener) => listener());

const SEND_MODE = new URLSearchParams(location.search).get("send");
/** Every send the demo was asked for, for checks in a browser. */
const sends: { threadId: string; text: string; key: string }[] = [];
(window as unknown as { __sends: typeof sends }).__sends = sends;
const fakeSend: SendMessage = (args) => {
  sends.push(args);
  if (SEND_MODE === "fail") return wait(null, 500).then(() => Promise.reject(Object.assign(new Error("This thread is archived"), { status: 409 })));
  if (SEND_MODE === "unknown") return wait(null, 500).then(() => Promise.reject(new TypeError("Failed to fetch")));
  return wait({ delivery: "sent" as const }, SEND_MODE === "slow" ? 4000 : 500);
};

/** `?contributors=github-down` or `discord-down` shows a source that did not answer. */
const contributorsState = () => (new URLSearchParams(location.search).get("contributors") as "github-down" | "discord-down" | null) ?? "ok";

function wait<T>(value: T, ms = 160): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

function Demo() {
  const [subPath, setSubPath] = useState(() => decodeURIComponent(location.hash.replace(/^#\/?/, "")));
  useEffect(() => {
    const onHash = () => setSubPath(decodeURIComponent(location.hash.replace(/^#\/?/, "")));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const refreshing = useRef(false);
  const scoring = useRef(false);

  const useChanged = useCallback((handler: () => void) => {
    const ref = useRef(handler);
    ref.current = handler;
    useEffect(() => {
      const listener = () => ref.current();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, []);
  }, []);

  const host = useMemo<FactoryHost>(
    () => ({
      runsList: () => wait(demoRunsList()),
      runDetail: (rootId, view) => wait(demoRunDetail(rootId, view)),
      contributorsList: () => wait(demoContributors(contributorsState())),
      contributorPr: (input) => wait(demoContributorPr(input, contributorsState())),
      dashboardGet: (projectId, range) => wait(demoDashboard(projectId, refreshing.current, range)),
      // Like the plugin: Refresh returns at once and the page refetches when the command lands.
      dashboardRefresh: (projectId, range) => {
        refreshing.current = true;
        setTimeout(() => {
          markRefreshed();
          refreshing.current = false;
          emitChanged();
        }, 1400);
        return wait(demoDashboard(projectId, true, range));
      },
      engineeringGet: (projectId) => wait(demoEngineering(projectId, scoring.current)),
      engineeringRefresh: (projectId) => {
        scoring.current = true;
        setTimeout(() => {
          markScored();
          scoring.current = false;
          emitChanged();
        }, 1400);
        return wait(demoEngineering(projectId, true));
      },
      useChanged,
      sendMessage: fakeSend,
      go: (route) => {
        location.hash = `/${routePath(route)}`;
      },
      openUrl: (url) => {
        window.open(url, "_blank", "noopener");
      },
      openThread: () => undefined,
    }),
    [useChanged],
  );

  return (
    <HostProvider value={host}>
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0 border-b border-border bg-muted px-4 py-1.5 text-center text-xs text-muted-foreground">
          Factory views demo on synthetic data. Every run, name and number here is made up.
        </div>
        <div className="min-h-0 flex-1">
          <FactoryPage subPath={subPath} />
        </div>
      </div>
    </HostProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
