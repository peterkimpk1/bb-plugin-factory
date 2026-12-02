// The demo: the plugin's own pages (src/ui) on the synthetic world, with
// hash routing in place of BB's navigation and a stand-in for BB's thread view.
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FactoryPage } from "../src/ui/factory-page";
import { HostProvider, routePath, type FactoryHost } from "../src/ui/host";
import { clock } from "../src/ui/format";
import { demoDashboard, demoRunDetail, demoRunsList, markRefreshed, transcripts, type Line } from "./world";

const listeners = new Set<() => void>();
const emitChanged = () => listeners.forEach((listener) => listener());

const WHO: Record<Line["who"], string> = { peter: "Peter", agent: "Parent agent", bb: "BB", automation: "Automation", assistant: "Agent" };

// `?conversation=fail` or `?conversation=slow` on the demo's URL makes every
// stand-in fail or load slowly, to show that the pane keeps those to itself.
// window.__conversations counts the stand-ins mounted now and ever.
const CONVERSATION_MODE = new URLSearchParams(location.search).get("conversation");
const conversations = { live: 0, mounted: 0 };
(window as unknown as { __conversations: typeof conversations }).__conversations = conversations;
const slowLoads = new Map<string, Promise<void>>();

function ThreadStandIn({ threadId }: { threadId: string }) {
  if (CONVERSATION_MODE === "fail") throw new Error("the demo was asked to fail every conversation");
  if (CONVERSATION_MODE === "slow") {
    if (!slowLoads.has(threadId)) slowLoads.set(threadId, new Promise((resolve) => setTimeout(resolve, 4000)));
    use(slowLoads.get(threadId)!);
  }
  useEffect(() => {
    conversations.live += 1;
    conversations.mounted += 1;
    return () => {
      conversations.live -= 1;
    };
  }, []);
  const lines = transcripts.get(threadId) ?? [];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-dashed border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground">
        Demo stand-in. In BB this pane is BB&apos;s own thread view for the selected agent.
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {lines.map((line, index) => (
          <div key={index} className={line.who === "assistant" ? "max-w-[85%]" : "ml-auto max-w-[85%] rounded-lg bg-muted px-3 py-2"}>
            <div className="mb-0.5 text-xs text-muted-foreground">
              {WHO[line.who]} · {clock(line.at)}
            </div>
            <div className="text-sm">{line.text}</div>
          </div>
        ))}
      </div>
      <div className="border-t border-border p-3">
        <div className="rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground">Message this agent…</div>
      </div>
    </div>
  );
}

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
      dashboardGet: (projectId) => wait(demoDashboard(projectId, refreshing.current)),
      // Like the plugin: Refresh returns at once and the page refetches when the command lands.
      dashboardRefresh: (projectId) => {
        refreshing.current = true;
        setTimeout(() => {
          markRefreshed();
          refreshing.current = false;
          emitChanged();
        }, 1400);
        return wait(demoDashboard(projectId, true));
      },
      useChanged,
      ThreadView: ThreadStandIn,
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
