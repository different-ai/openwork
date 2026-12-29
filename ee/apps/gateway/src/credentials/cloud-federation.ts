import { readFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { AssumeRoleCommand, STSClient, type AssumeRoleCommandInput } from "@aws-sdk/client-sts"
import { createInferenceEgressFetch } from "@openwork-ee/gateway-upstreams"
import { z } from "zod"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { GOOGLE_CLOUD_PLATFORM_SCOPE, generateAwsExternalId, type InferenceProviderSecret } from "@openwork/types/den/inference"
import type { GatewayAwsKeysSecret } from "@openwork/types/den/gateway"
import { bedrockEmail } from "./bedrock-email.js"
import { cloudFederationEnabled } from "../features.js"

type Target = Extract<InferenceProviderSecret, { kind: "aws_assume_role" | "gcp_workload_identity" }>
export type FederationIdentity = { organizationId: string; orgMembershipId: string }
type Lease = { expires: number } & ({ kind: "aws_keys"; awsKeys: GatewayAwsKeysSecret; attributionEmail?: string } | { kind: "secret"; secret: string })
type Unavailable = { kind: "error"; message: string }

const configSchema = z.object({
  type: z.literal("external_account"),
  audience: z.string().regex(/^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[\w-]+\/providers\/[\w-]+$/),
  subject_token_type: z.literal("urn:ietf:params:oauth:token-type:jwt"),
  token_url: z.literal("https://sts.googleapis.com/v1/token"),
  service_account_impersonation_url: z.string(),
  credential_source: z.object({ file: z.string().refine(isAbsolute), format: z.object({ type: z.literal("text") }).optional() }),
})

export async function googleLease(email: string, org: string, scope: string, dir = process.env.GATEWAY_VERTEX_FEDERATION_DIR, fetchToken = createInferenceEgressFetch({ allowedOrigins: new Set() })): Promise<Lease> {
  if (!dir || !isAbsolute(dir)) throw new Error("Federation directory is missing")
  const config = configSchema.parse(JSON.parse(await readFile(join(dir, org, email + ".json"), "utf8")))
  const endpoint = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + email + ":generateAccessToken"
  if (config.service_account_impersonation_url !== endpoint) throw new Error("Service account mismatch")
  const subjectToken = (await readFile(config.credential_source.file, "utf8")).trim()
  if (!subjectToken || subjectToken.length > 16_384) throw new Error("Invalid workload token")
  const signal = AbortSignal.timeout(15_000)
  const exchange = await fetchToken(config.token_url, {
    method: "POST", signal, redirect: "error",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      audience: config.audience, subject_token_type: config.subject_token_type, subject_token: subjectToken,
      scope: "https://www.googleapis.com/auth/iam",
    }),
  })
  if (!exchange.ok) throw new Error("Workload token exchange failed")
  const bearer = z.string().min(1).max(16_384).regex(/^[A-Za-z0-9._~+\/-]+=*$/)
  const workload = z.object({ access_token: bearer }).parse(await exchange.json())
  const impersonation = await fetchToken(endpoint, {
    method: "POST", signal, redirect: "error",
    headers: { authorization: "Bearer " + workload.access_token, "content-type": "application/json" },
    body: JSON.stringify({ scope: [scope], lifetime: "900s" }),
  })
  if (!impersonation.ok) throw new Error("Service account impersonation failed")
  const lease = z.object({ accessToken: bearer, expireTime: z.iso.datetime() }).parse(await impersonation.json())
  return { kind: "secret", secret: lease.accessToken, expires: Date.parse(lease.expireTime) }
}

const sts = new STSClient({ region: process.env.AWS_REGION || "us-east-1", maxAttempts: 2 })
const assumeRole = (input: AssumeRoleCommandInput) => sts.send(new AssumeRoleCommand(input), { abortSignal: AbortSignal.timeout(10_000) })

export async function bedrockLease(role: string, externalId: string, identity: FederationIdentity, assume = assumeRole, attributionEmail?: string): Promise<Lease> {
  const member = identity.orgMembershipId
  const input = { RoleArn: role, RoleSessionName: attributionEmail ?? member, SourceIdentity: member, DurationSeconds: 900,
    Tags: [{ Key: "OpenWorkMember", Value: member }, { Key: "OpenWorkOrganization", Value: identity.organizationId }] }
  for (const wrongId of [undefined, generateAwsExternalId()]) {
    try { await assume({ ...input, ExternalId: wrongId }) }
    catch (error) {
      if (error instanceof Error && error.name === "AccessDenied") continue
      throw error
    }
    throw new Error("Role must require the assigned external ID")
  }
  const { Credentials: keys } = await assume({ ...input, ExternalId: externalId })
  if (!keys?.AccessKeyId || !keys.SecretAccessKey || !keys.SessionToken || !keys.Expiration) throw new Error("AWS returned no credentials")
  return { kind: "aws_keys", ...(attributionEmail ? { attributionEmail } : {}), awsKeys: { accessKeyId: keys.AccessKeyId, secretAccessKey: keys.SecretAccessKey, sessionToken: keys.SessionToken }, expires: keys.Expiration.getTime() }
}

export function createFederationMinter(deps = { enabled: cloudFederationEnabled, bedrock: bedrockLease, vertex: googleLease, now: Date.now }, resolveEmail = bedrockEmail) {
  const cache = new Map<string, Lease>()
  const pending = new Map<string, Promise<Lease>>()
  return async (target: Target, identity: FederationIdentity, googleScope = GOOGLE_CLOUD_PLATFORM_SCOPE): Promise<Lease | Unavailable> => {
    if (!isDenTypeId("organization", identity.organizationId) || !isDenTypeId("member", identity.orgMembershipId)) {
      return { kind: "error", message: "Federation requires an authenticated organization member." }
    }
    try {
      if (!await deps.enabled(identity.organizationId)) return { kind: "error", message: "Federated inference credentials are disabled." }
      const aws = target.kind === "aws_assume_role"
      const email = aws ? await resolveEmail(identity, target.roleArn) : undefined
      const key = JSON.stringify([identity.organizationId, target, aws ? identity.orgMembershipId : googleScope, email])
      const current = cache.get(key)
      if (current && current.expires > deps.now() + 60_000) return current
      let flight = pending.get(key)
      if (!flight) {
        if (pending.size >= 256) return { kind: "error", message: "Federation is busy. Try again shortly." }
        flight = (aws ? deps.bedrock(target.roleArn, target.externalId, identity, undefined, email) : deps.vertex(target.serviceAccountEmail, identity.organizationId, googleScope))
          .then(lease => {
            if (!Number.isFinite(lease.expires) || lease.expires <= deps.now()) throw new Error("Expired credentials")
            if (cache.size >= 1024) {
              const oldest = cache.keys().next()
              if (!oldest.done) cache.delete(oldest.value)
            }
            cache.set(key, lease)
            return lease
          }).finally(() => pending.delete(key))
        pending.set(key, flight)
      }
      return await flight
    } catch {
      return { kind: "error", message: target.kind === "aws_assume_role"
        ? "Could not assume the Bedrock role. Check the Gateway principal, required external ID, source identity and session tag permissions."
        : "Could not obtain a Vertex token. Check the organization's workload identity configuration and service account binding." }
    }
  }
}

export const mintFederatedCredential = createFederationMinter()
