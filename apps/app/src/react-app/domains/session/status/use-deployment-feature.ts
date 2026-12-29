import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"

import { createDenClient, readDenSettings } from "@/app/lib/den"

export const DEPLOYMENT_FEATURE_STALE_MS = 5 * 60_000

export const deploymentFeaturesQueryKey = (settings: { baseUrl: string; apiBaseUrl?: string }) =>
  ["den", "deployment-features", settings.baseUrl, settings.apiBaseUrl];

export type DeploymentFeatureSnapshot = { enabled: boolean | undefined; updatedAt: number }

export function useDeploymentFeatures<T>(select: (features: Record<string, boolean>) => T, enabled = true) {
  const settings = readDenSettings()
  const { baseUrl, apiBaseUrl } = settings
  const client = useMemo(() => createDenClient({ baseUrl, apiBaseUrl }), [baseUrl, apiBaseUrl])
  return useQuery({
    queryKey: deploymentFeaturesQueryKey(settings),
    queryFn: () => client.getDeploymentFeatures(),
    enabled,
    staleTime: DEPLOYMENT_FEATURE_STALE_MS,
    refetchInterval: DEPLOYMENT_FEATURE_STALE_MS,
    refetchIntervalInBackground: true,
    retry: false,
    select,
  })
}

export function useDeploymentFeature(key: "remoteDesktopDeviceLogin"): DeploymentFeatureSnapshot {
  const deployment = useDeploymentFeatures((features) => typeof features[key] === "boolean" ? features[key] : undefined)
  return { enabled: deployment.isError || deployment.isPending ? undefined : deployment.data, updatedAt: deployment.dataUpdatedAt }
}
