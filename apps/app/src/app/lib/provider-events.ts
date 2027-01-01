export const newProvidersEvent = "openwork-new-providers-available";

export type ProviderCatalogScope = {
  baseUrl: string;
  directory?: string;
  reason?: "native" | "reconnect" | "model_failure";
};
const catalogListeners = new Set<(scope: ProviderCatalogScope) => void>();

export function subscribeProviderCatalogChanges(listener: (scope: ProviderCatalogScope) => void) {
  catalogListeners.add(listener);
  return () => { catalogListeners.delete(listener); };
}

export function dispatchProviderCatalogChanged(scope: ProviderCatalogScope) {
  for (const listener of catalogListeners) listener(scope);
}

const inventoryListeners = new Set<(organizationId: string) => void>();

export function subscribeGatewayInventoryChanges(listener: (organizationId: string) => void) {
  inventoryListeners.add(listener);
  return () => { inventoryListeners.delete(listener); };
}

export function dispatchGatewayInventoryChanged(organizationId: string) {
  for (const listener of inventoryListeners) listener(organizationId);
}

const defaultListeners = new Set<() => void>();

export function subscribeChatDefaults(listener: () => void) {
  defaultListeners.add(listener);
  return () => { defaultListeners.delete(listener); };
}

export function dispatchChatDefaultsChanged() {
  for (const listener of defaultListeners) listener();
}

export type NewProviderInfo = {
  id: string;
  name: string;
  providerId: string;
  firstModelId?: string;
  firstModelName?: string;
};

export type NewProvidersEventDetail = {
  providers: NewProviderInfo[];
  newProviderCount?: number;
  newModelCount?: number;
  source: "cloud_sync" | "local_config" | "models_refresh" | "sign_in";
};

export function dispatchNewProviders(detail: NewProvidersEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<NewProvidersEventDetail>(newProvidersEvent, { detail }),
  );
}
