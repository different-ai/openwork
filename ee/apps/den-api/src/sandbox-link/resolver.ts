import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  decideSandboxBackend,
  SANDBOX_USES,
  SANDBOX_USE_SUPPORT,
  type SandboxDecision,
  type SandboxLinkManager,
  type SandboxLinkView,
  type SandboxRunnerLink,
  type SandboxUse,
  type SandboxUseStatus,
} from "@openwork/types/den/sandbox-link"
import { db } from "../db.js"
import { env } from "../env.js"
import { getOrganizationFeatures, type FeatureMap } from "../features.js"
import { readOrganizationSandboxLink, readOrganizationSandboxLinkWithKey } from "./store.js"

type SandboxFeatures = Pick<FeatureMap, "workbotDifferently" | "sandboxLink">
export type ResolveSandboxLinkOptions = { includeSecret?: boolean; features?: SandboxFeatures }
export type ResolvedSandboxDecision = SandboxDecision & { managedBy: SandboxLinkManager | null; link?: SandboxRunnerLink }

function readFeatures(organizationId: string): Promise<SandboxFeatures> {
  return getOrganizationFeatures(organizationId, { database: db.$primary })
}

function gateOn(use: SandboxUse, features: SandboxFeatures): boolean {
  if (use === "workbot_computer") return features.workbotDifferently
  if (use === "agent_computer") return features.sandboxLink
  return false
}

export async function resolveSandboxLink(
  organizationId: string,
  use: SandboxUse,
  options: ResolveSandboxLinkOptions = {},
): Promise<ResolvedSandboxDecision> {
  const id = normalizeDenTypeId("organization", organizationId)
  const supported = SANDBOX_USE_SUPPORT[use].missing.length === 0
  const secret = options.includeSecret && supported
  const deployment = env.sandboxLink
  const [own, features] = await Promise.all([
    secret ? readOrganizationSandboxLinkWithKey(id) : readOrganizationSandboxLink(id),
    options.features ?? (supported ? readFeatures(id) : { workbotDifferently: false, sandboxLink: false }),
  ])
  const decision = decideSandboxBackend({ use, organizationLink: own !== null, deploymentLink: deployment !== undefined, gateOn: gateOn(use, features) })
  const link = secret && own && "apiKey" in own.link ? own.link : secret && decision.source === "deployment" ? deployment : undefined
  return { ...decision, managedBy: own?.managedBy ?? null, ...(link ? { link } : {}) }
}

function statuses(features: SandboxFeatures, organizationLink: boolean): SandboxUseStatus[] {
  return SANDBOX_USES.map((use) => {
    const { backend, reason, missing } = decideSandboxBackend({
      use, organizationLink, deploymentLink: env.sandboxLink !== undefined, gateOn: gateOn(use, features),
    })
    return { use, backend, reason, missing: [...missing] }
  })
}

export async function sandboxUseStatuses(organizationId: string): Promise<SandboxUseStatus[]> {
  const id = normalizeDenTypeId("organization", organizationId)
  const [own, features] = await Promise.all([readOrganizationSandboxLink(id), readFeatures(id)])
  return statuses(features, own !== null)
}

export async function readSandboxLinkView(organizationId: string): Promise<SandboxLinkView> {
  const id = normalizeDenTypeId("organization", organizationId)
  const [own, features] = await Promise.all([readOrganizationSandboxLink(id), readFeatures(id)])
  const uses = statuses(features, own !== null)
  if (own) return { link: own.link, source: "organization", managedBy: own.managedBy, editable: own.managedBy !== "config", uses }
  const deployment = env.sandboxLink
  const link = deployment && env.features.deployment === "self_hosted" ? {
    url: deployment.url,
    projectId: deployment.projectId,
    template: deployment.template,
    portMode: deployment.portMode,
    contractCommit: deployment.contractCommit ?? null,
    hasApiKey: true,
    updatedAt: null,
  } : null
  return { link, source: deployment ? "deployment" : "none", managedBy: null, editable: true, uses }
}
