import { createContext } from "react";
import { getConnectedProviderItems } from "@/react-app/infra/provider-list-query";

export type CloudCatalogState = "loading" | "ready" | "empty" | "error";

type CloudCatalogStatus = {
  state: CloudCatalogState;
  message: string | null;
  retryable: boolean;
};

export type CloudCatalogControls = {
  cloudCatalogState?: CloudCatalogState;
  cloudCatalogMessage?: string | null;
  cloudCatalogOutage?: boolean;
  onRetryCloudCatalog?: () => void;
};

export const CloudEngineCatalogContext = createContext<CloudCatalogControls | null>(null);

function catalogErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

export function canRetryCloudCatalog(error: unknown) {
  if (typeof error === "object" && error !== null && "retryable" in error && error.retryable === false) return false;
  const code = catalogErrorCode(error);
  return code !== "no_models_available" && code !== "cloud_model_not_configured";
}

export function isCloudCatalogOutage(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error && error.status === 503
    && catalogErrorCode(error) === "cloud_catalog_unavailable" && "retryable" in error && error.retryable === true;
}

export function cloudCatalogStatus({ hasModels, error }: { hasModels?: boolean; error?: unknown }): CloudCatalogStatus {
  if (catalogErrorCode(error) === "no_models_available" || (!error && hasModels === false)) {
    return { state: "empty", message: "No models are available to you for Cloud chats. Ask an admin for model access.", retryable: !error };
  }
  if (error) {
    return { state: "error", message: "Couldn’t load models. Try again.", retryable: canRetryCloudCatalog(error) };
  }
  return { state: hasModels === undefined ? "loading" : "ready", message: null, retryable: false };
}

export function cloudEngineCatalogStatus(query: {
  data?: Parameters<typeof getConnectedProviderItems>[0];
  error: unknown;
  isPlaceholderData: boolean;
}) {
  const hasModels = query.data && !query.isPlaceholderData
    ? getConnectedProviderItems(query.data).some((provider) => Object.keys(provider.models).length > 0)
    : undefined;
  return cloudCatalogStatus({ hasModels, error: query.error });
}
