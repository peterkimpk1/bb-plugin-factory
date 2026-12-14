// Factory: five pages in one BB nav panel. Runs lists what was started, by
// whom and where it stands; a run page shows the selected agent's
// conversation from the index beside a timeline; Contributors lists each
// person's Discord requests, issues and pull requests; the dashboard renders
// the project's metrics command, and Engineering its factory score. The pages read; the one thing the panel sends is
// what a person types in a run page's message box (`sendMessage` below).
import { useCallback, useMemo, useRef } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { CHANGED_CHANNEL, type rpcContract } from "./src/contract";
import { FactoryPage } from "./src/ui/factory-page";
import { HostProvider, routePath, type FactoryHost } from "./src/ui/host";

const PANEL_PATH = "factory";

function FactoryPanel({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const sdk = useSdk();
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;

  const useChanged = useCallback((handler: () => void) => {
    // Called inside the pages' own hooks, so it follows the rules of hooks.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useRealtime(CHANGED_CHANNEL, () => handler());
  }, []);

  const host = useMemo<FactoryHost>(
    () => ({
      runsList: () => rpcRef.current.call("runs_list", null),
      runDetail: (rootId, view) => rpcRef.current.call("run_detail", { rootId, until: view.until, threadId: view.threadId, before: view.before }),
      contributorsList: () => rpcRef.current.call("contributors_list", null),
      contributorPr: (input) => rpcRef.current.call("contributor_pr", input),
      dashboardGet: (projectId, range) => rpcRef.current.call("dashboard_get", { projectId, range }),
      dashboardRefresh: (projectId, range) => rpcRef.current.call("dashboard_refresh", { projectId, range }),
      engineeringGet: (projectId) => rpcRef.current.call("engineering_get", { projectId }),
      engineeringRefresh: (projectId) => rpcRef.current.call("engineering_refresh", { projectId }),
      useChanged,
      // The person's own message, through BB's thread send, with their session.
      // BB decides whether it starts a turn, steers the running one or queues.
      sendMessage: async ({ threadId, text }) => {
        const answer = await sdkRef.current.threads.send({ threadId, input: [{ type: "text", text, mentions: [] }], mode: "auto" });
        return { delivery: answer.delivery };
      },
      go: (route) => navigateRef.current.toPluginPanel(PANEL_PATH, { subPath: routePath(route) }),
      openUrl: (url) => {
        navigateRef.current.openUrl(url);
      },
      // BB's full thread view, not a split beside the panel.
      openThread: (threadId) => navigateRef.current.toThread(threadId),
    }),
    [useChanged],
  );

  return (
    <HostProvider value={host}>
      <FactoryPage subPath={subPath} />
    </HostProvider>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "factory",
    title: "Factory",
    icon: "factory/factory",
    path: PANEL_PATH,
    component: FactoryPanel,
  });
});
