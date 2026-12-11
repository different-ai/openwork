"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchDeploymentFeatureEnabled } from "../../../_lib/deployment-features";

export function useConnectedAppsFeature() {
  return useQuery({
    queryKey: ["deployment-feature", "poppyDiscovery"],
    queryFn: () => fetchDeploymentFeatureEnabled("poppyDiscovery"),
  });
}
