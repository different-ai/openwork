import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createDenClient, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { dispatchGatewayInventoryChanged, subscribeChatDefaults, subscribeProviderCatalogChanges } from "@/app/lib/provider-events";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { isWindowInView, subscribeWindowInView } from "@/react-app/infra/window-in-view";
import { gatewayAssignmentsQueryKey, providerCatalogQueryKey, providerListQueryKey } from "@/react-app/infra/provider-list-query";
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration";
import { useDesktopConfig } from "./desktop-config-provider";
import { useOrgFeatureState } from "./use-org-feature";

export function refreshCloudModels(client: QueryClient, baseUrl: string, organizationId: string) {
  void client.invalidateQueries({ queryKey: providerListQueryKey({ baseUrl }).slice(0, 2) });
  void client.invalidateQueries({ queryKey: providerCatalogQueryKey({ baseUrl }).slice(0, 2) });
  void client.invalidateQueries({ queryKey: gatewayAssignmentsQueryKey(organizationId) });
  void client.invalidateQueries({ queryKey: ["den", "cloud-chat-composer"] });
}

export function watchModelInventory(
  open: (signal: AbortSignal, receive: (revision: string) => void) => Promise<void>,
  refresh: () => void,
) {
  let controller: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let lastRevision: string | undefined;
  let delay = 2_000;
  const stop = () => {
    clearTimeout(retry);
    controller?.abort();
    controller = undefined;
  };
  const connect = () => {
    stop();
    if (!isWindowInView()) return;
    controller = new AbortController();
    const { signal } = controller;
    void open(signal, revision => {
      if (signal.aborted) return;
      delay = 2_000;
      if (revision === lastRevision) return;
      lastRevision = revision;
      refresh();
    }).catch(() => undefined).finally(() => {
      if (signal.aborted) return;
      retry = setTimeout(connect, delay);
      delay = Math.min(60_000, 2 * delay);
    });
  };
  const unsubscribe = subscribeWindowInView(visible => visible ? connect() : stop());
  connect();
  return () => { unsubscribe(); stop(); };
}

const emptySnapshot = () => null;

export function useChatModelSync(active: boolean) {
  const client = useQueryClient();
  const engine = useCloudEngine();
  const { refresh } = useDesktopConfig();
  const health = useOrgFeatureState("modelCredentialHealth", { active }).enabled;
  const subscribe = useCallback(() => {
    if (!active || !engine) return emptySnapshot;
    const settings = readDenSettings();
    if (settings.activeOrgId !== engine.orgId || settings.authToken !== engine.token) return emptySnapshot;
    const unsubscribeDefaults = subscribeChatDefaults(() => {
      if (isDenSessionSnapshotCurrent(settings)) refreshCloudModels(client, engine.baseUrl, engine.orgId);
    });
    if (!health) return unsubscribeDefaults;
    const update = () => {
      if (!isDenSessionSnapshotCurrent(settings)) return;
      void refresh();
      refreshCloudModels(client, engine.baseUrl, engine.orgId);
    };
    const unsubscribe = subscribeProviderCatalogChanges(scope => {
      if (scope.reason === "native" || scope.reason === "reconnect" || scope.reason === "model_failure") update();
    });
    if (isDesktopRuntime()) return () => { unsubscribeDefaults(); unsubscribe(); };
    const den = createDenClient({ baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, token: engine.token });
    const stop = watchModelInventory((signal, receive) => den.openProviderInventoryStream(engine.orgId, signal, receive), () => {
      if (!isDenSessionSnapshotCurrent(settings)) return;
      dispatchGatewayInventoryChanged(engine.orgId);
      update();
    });
    return () => { unsubscribeDefaults(); unsubscribe(); stop(); };
  }, [active, health, client, engine, refresh]);
  useSyncExternalStore(subscribe, emptySnapshot, emptySnapshot);
}
