import { AsyncLocalStorage } from "node:async_hooks"
import { AuthAccountTable, AuthSessionTable } from "@openwork-ee/den-db/schema"
import { db } from "./db.js"
import { env } from "./env.js"

/**
 * What the deployment job brings to an SSO connection: the DNS value its operator published,
 * and which connection of the file that value belongs to.
 */
export type DeploymentSsoTrust = {
  domainToken: string | null
  domainTokenBinding: string | null
  /** Sorted domains of the connection the token was supplied for. */
  domainTokenDomains: readonly string[]
  /** The conventional client secret name of a connection whose secret was omitted and not bound. */
  unboundClientSecret?: string
}

const deploymentTrust = new AsyncLocalStorage<DeploymentSsoTrust>()

export const DEPLOYMENT_SSO_TRUST_REQUIRED = "SSO deployment activation requires a self-hosted, single-organization deployment job."

/** Runs `fn` as the deployment job: the only scope in which a connection is enabled without a dashboard test. */
export function runWithDeploymentSsoTrust<T>(trust: DeploymentSsoTrust, fn: () => Promise<T>): Promise<T> {
  return deploymentTrust.run(trust, fn)
}

export function deploymentSsoTrust(): DeploymentSsoTrust | null {
  if (env.orgMode !== "single_org" || env.features.deployment !== "self_hosted") return null
  return deploymentTrust.getStore() ?? null
}

type Reader = Pick<typeof db.$primary, "select">

/**
 * Why the job may not enable a connection without a test sign-in, or null when it may.
 * It may only while nobody has signed in, so no one can lose access to a wrong configuration,
 * and only when the owner list is pinned, so the first sign-in cannot claim ownership.
 */
export async function deploymentSsoActivationBlocker(reader: Reader = db.$primary): Promise<string | null> {
  if (!deploymentSsoTrust()) return DEPLOYMENT_SSO_TRUST_REQUIRED
  if (env.singleOrg.ownerEmails.length === 0) {
    return "Set DEN_SINGLE_ORG_OWNER_EMAILS before the deployment job enables SSO: with an empty owner list the first person to sign in would become the owner."
  }
  const [account] = await reader.select({ id: AuthAccountTable.id }).from(AuthAccountTable).limit(1)
  const [session] = account ? [account] : await reader.select({ id: AuthSessionTable.id }).from(AuthSessionTable).limit(1)
  if (session) {
    return "People have already signed in to this installation, so the deployment job does not enable or replace an SSO connection without a test sign-in. Set enabled to false in the file, or change, test and enable the connection in Settings › Auth & Security."
  }
  return null
}
