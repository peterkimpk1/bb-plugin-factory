// Factory: three read-only pages in one BB nav panel. Runs lists what was
// started, by whom and where it stands; a run page shows BB's own thread view
// beside a timeline; the dashboard renders the project's metrics command.
import { useCallback, useMemo, useRef } from "react";
import { ThreadChat, definePluginApp, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { CHANGED_CHANNEL, type rpcContract } from "./src/contract";
import { FactoryPage } from "./src/ui/factory-page";
import { HostProvider, routePath, type FactoryHost } from "./src/ui/host";

const PANEL_PATH = "factory";

function BbThreadView({ threadId }: { threadId: string }) {
  return <ThreadChat threadId={threadId} variant="full" layout="contained" permissionPolicy="inherit" className="h-full" />;
}

function FactoryPanel({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const useChanged = useCallback((handler: () => void) => {
    // Called inside the pages' own hooks, so it follows the rules of hooks.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useRealtime(CHANGED_CHANNEL, () => handler());
  }, []);

  const host = useMemo<FactoryHost>(
    () => ({
      runsList: () => rpcRef.current.call("runs_list", null),
      runDetail: (rootId, view) => rpcRef.current.call("run_detail", { rootId, until: view.until, threadId: view.threadId }),
      dashboardGet: (projectId) => rpcRef.current.call("dashboard_get", { projectId }),
      dashboardRefresh: (projectId) => rpcRef.current.call("dashboard_refresh", { projectId }),
      useChanged,
      ThreadView: BbThreadView,
      go: (route) => navigateRef.current.toPluginPanel(PANEL_PATH, { subPath: routePath(route) }),
      openUrl: (url) => {
        navigateRef.current.openUrl(url);
      },
      openThread: (threadId) => navigateRef.current.toThread(threadId, { split: true }),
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
