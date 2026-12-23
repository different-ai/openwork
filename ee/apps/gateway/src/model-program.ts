import { createHash, createPublicKey, verify } from "node:crypto"
import { z } from "zod"
import { OPENAI_CYBER_PROGRAM } from "@openwork/types/den/gateway"
import type { GatewayGrantSelection } from "./provider-access.js"

export const MODEL_PROGRAM_PROOF = "x-openwork-model-program-proof"

const proofSchema = z.strictObject({
  timestamp: z.number().int().positive(),
  country: z.string().regex(/^[A-Z]{2}$/),
  repositoryId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  signature: z.string().regex(/^[a-zA-Z0-9_-]{86}$/),
})

export function authorizeModelProgram(input: {
  program: string
  organizationId: string
  orgMembershipId: string
  selection: GatewayGrantSelection
  url: URL
  body: Uint8Array | string | null
  proof: string | null
  publicKey: string | undefined
  grants: ReadonlySet<string>
  now: number
}): boolean {
  const { program, organizationId, orgMembershipId, selection, url, body, proof, publicKey, grants, now } = input
  const { grant, credentialSet } = selection.row
  if (!publicKey || !grants.size || !proof || proof.length > 1024 || !body
    || grant.org_membership_id !== orgMembershipId || grant.team_id !== null || credentialSet.credential_mode !== "org"
    || url.href !== "https://api.openai.com/v1/responses") return false
  try {
    const { timestamp, country, repositoryId, signature } = proofSchema.parse(JSON.parse(Buffer.from(proof, "base64url").toString("utf8")))
    if (timestamp > now || now - timestamp > 30_000 || program !== OPENAI_CYBER_PROGRAM.id || country !== OPENAI_CYBER_PROGRAM.country) return false
    const scope = [program, organizationId, credentialSet.id, orgMembershipId, country, repositoryId].join(":")
    if (!grants.has(scope)) return false
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" })
    if (key.asymmetricKeyType !== "ed25519") return false
    const digest = createHash("sha256").update(body).digest("hex")
    const message = `openwork-model-program-v1\n${scope}\n${timestamp}\n${digest}`
    return verify(null, new TextEncoder().encode(message), key, Uint8Array.from(Buffer.from(signature, "base64url")))
  } catch {
    return false
  }
}
