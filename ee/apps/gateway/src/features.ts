import { readFeatures } from "@openwork-ee/den-db/organization-features"

export async function modelProfilesEnabled(organizationId: string): Promise<boolean> {
  const [{ db }, { env }] = await Promise.all([import("./db.js"), import("./env.js")])
  return (await readFeatures(db.$primary, organizationId, env.features)).gatewayModelProfiles
}

export async function bedrockGuardrailsEnabled(organizationId: string): Promise<boolean> {
  const [{ db }, { env }] = await Promise.all([import("./db.js"), import("./env.js")])
  return (await readFeatures(db.$primary, organizationId, env.features)).bedrockGuardrails
}

export async function cloudFederationEnabled(organizationId: string): Promise<boolean> {
  const [{ db }, { env }] = await Promise.all([import("./db.js"), import("./env.js")])
  return (await readFeatures(db.$primary, organizationId, env.features)).gatewayCloudFederation
}

export async function ssoModelSignInEnabled(organizationId: string): Promise<boolean> {
  const [{ db }, { env }] = await Promise.all([import("./db.js"), import("./env.js")])
  return (await readFeatures(db.$primary, organizationId, env.features)).ssoModelSignIn
}

const vertexAiScope = new Map<string, { enabled: boolean; until: number }>()

export async function vertexAiScopeEnabled(organizationId: string): Promise<boolean> {
  const cached = vertexAiScope.get(organizationId)
  if (cached && cached.until > Date.now()) return cached.enabled
  const [{ db }, { env }] = await Promise.all([import("./db.js"), import("./env.js")])
  const enabled = (await readFeatures(db.$primary, organizationId, env.features)).vertexAiScope
  if (vertexAiScope.size >= 1024) vertexAiScope.clear()
  vertexAiScope.set(organizationId, { enabled, until: Date.now() + 30_000 })
  return enabled
}
