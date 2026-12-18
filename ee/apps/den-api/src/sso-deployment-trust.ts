import { AsyncLocalStorage } from "node:async_hooks"
import { AuthAccountTable, AuthSessionTable } from "@openwork-ee/den-db/schema"
import { db } from "./db.js"
import { env } from "./env.js"

export type DeploymentSsoTrust = {
  domainToken: string | null
  domainTokenBinding: string | null
  domainTokenDomains: readonly string[]
  unboundClientSecret?: string
}

const deploymentTrust = new AsyncLocalStorage<DeploymentSsoTrust>()

export const DEPLOYMENT_SSO_TRUST_REQUIRED = "SSO deployment activation requires a self-hosted, single-organization deployment job."

export function runWithDeploymentSsoTrust<T>(trust: DeploymentSsoTrust, fn: () => Promise<T>): Promise<T> {
  return deploymentTrust.run(trust, fn)
}

export function deploymentSsoTrust(): DeploymentSsoTrust | null {
  if (env.orgMode !== "single_org" || env.features.deployment !== "self_hosted") return null
  return deploymentTrust.getStore() ?? null
}

type Reader = Pick<typeof db.$primary, "select">

export async function deploymentSsoActivationBlocker(reader: Reader = db.$primary): Promise<string | null> {
  if (!deploymentSsoTrust()) return DEPLOYMENT_SSO_TRUST_REQUIRED
  if (env.singleOrg.ownerEmails.length === 0) {
    return "Set DEN_SINGLE_ORG_OWNER_EMAILS before the deployment job enables SSO: with an empty owner list the first person to sign in would become the owner."
  }
  const [account] = await reader.select({ id: AuthAccountTable.id }).from(AuthAccountTable).limit(1)
  const [session] = account ? [account] : await reader.select({ id: AuthSessionTable.id }).from(AuthSessionTable).limit(1)
  if (session) {
    return "People have already signed in to this installation, so the deployment job only updates the credentials of a connection that is already enabled. Enabling a connection, or changing its identity provider, protocol or domains, needs a test sign-in: set enabled to false in the file, or make the change in Settings › Auth & Security."
  }
  return null
}
