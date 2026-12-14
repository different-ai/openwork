import { z } from "zod"
import { organizationServiceReadinessSchema } from "@openwork/types/den/service-readiness"

export const deploymentCapabilitiesSchema = z.object({
  version: z.literal(1),
  aiGateway: z.boolean(),
  deployment: z.enum(["cloud", "self_hosted"]).optional(),
  serviceReadiness: organizationServiceReadinessSchema.optional().catch(undefined),
  controlMap: z.object({
    canCheckServices: z.boolean().optional(),
    automationRuntime: z.boolean(),
    desktopEnabled: z.boolean(),
    runnerConfigured: z.boolean(),
    policy: z.object({ desktop: z.boolean(), cloud: z.boolean() }),
    computerSizesConfigured: z.boolean().optional(),
  }).optional().catch(undefined),
})

export type DeploymentCapabilities = z.infer<typeof deploymentCapabilitiesSchema>

export function parseDeploymentCapabilities(value: unknown): DeploymentCapabilities {
  const parsed = deploymentCapabilitiesSchema.safeParse(value)
  return parsed.success ? parsed.data : { version: 1, aiGateway: false }
}
