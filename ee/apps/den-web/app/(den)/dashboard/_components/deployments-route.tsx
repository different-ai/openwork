"use client";

import { GuidedDeploymentPage, GuidedDeploymentsList } from "./managed-deployments-guided";

export function DeploymentsRoute({ deploymentId }: { deploymentId?: string }) {
  return deploymentId ? <GuidedDeploymentPage deploymentId={deploymentId} /> : <GuidedDeploymentsList />;
}
