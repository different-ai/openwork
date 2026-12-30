import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { AWS_EXTERNAL_ID_PATTERN } from "@openwork/types/den/inference"
import { parseGatewayProviderSecret } from "@openwork/types/den/gateway"
import { and, eq, isNull, ne, or } from "@openwork-ee/den-db/drizzle"
import { GatewayAwsRoleLockTable, GatewayProviderCredentialTable } from "@openwork-ee/den-db/schema"
import type { db } from "../db.js"
import { env } from "../env.js"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Reader = Pick<Transaction, "select">
type OrganizationId = typeof GatewayProviderCredentialTable.$inferSelect.organization_id
type Refusal = { status: 400 | 409; code: string; message: string }

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567"
const PART_BYTES = 10
const PART_LENGTH = 16

function base32(bytes: Uint8Array): string {
  let bits = ""
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0")
  return (bits.match(/.{5}/g) ?? []).map((group) => BASE32[Number.parseInt(group, 2)]).join("")
}

function signature(organizationId: string, nonce: string): string {
  const digest = createHmac("sha256", env.betterAuthSecret).update(JSON.stringify(["openwork:aws-role-external-id:v1", organizationId, nonce])).digest()
  return base32(digest.subarray(0, PART_BYTES))
}

export function issueAwsExternalId(organizationId: string): string {
  const nonce = base32(randomBytes(PART_BYTES))
  return `owx_${nonce}${signature(organizationId, nonce)}`
}

export function isIssuedAwsExternalId(organizationId: string, externalId: string): boolean {
  if (!AWS_EXTERNAL_ID_PATTERN.test(externalId)) return false
  const value = externalId.slice("owx_".length)
  const nonce = value.slice(0, PART_LENGTH)
  return timingSafeEqual(Buffer.from(value.slice(PART_LENGTH)), Buffer.from(signature(organizationId, nonce)))
}

export function awsRoleKey(roleArn: string): string {
  return createHash("sha256").update(roleArn.toLowerCase()).digest("hex")
}

export function awsRoleSharingApproved(organizationId: string, roleArn: string, pairs = env.gatewaySharedAwsRoles): boolean {
  return pairs?.split(";").some((pair) => pair.trim() === `${organizationId}=${roleArn}`) ?? false
}

function savedRole(secret: string): { roleArn: string; externalId: string } | null {
  try {
    const parsed = parseGatewayProviderSecret("aws_assume_role", secret)
    return parsed.kind === "aws_assume_role" ? parsed : null
  } catch { return null }
}

function activeRoles(reader: Reader, where: ReturnType<typeof and>) {
  return reader.select({ secret: GatewayProviderCredentialTable.secret }).from(GatewayProviderCredentialTable)
    .where(and(eq(GatewayProviderCredentialTable.kind, "aws_assume_role"), eq(GatewayProviderCredentialTable.status, "active"), where))
}

const INVALID_ROLE: Refusal = { status: 400, code: "invalid_credential", message: "Enter a valid role ARN and use the external ID OpenWork created." }

export async function awsRoleRefusal(reader: Reader, organizationId: OrganizationId, secret: string, options: { lock?: boolean } = {}): Promise<Refusal | null> {
  const role = savedRole(secret)
  if (!role) return INVALID_ROLE
  if (!isIssuedAwsExternalId(organizationId, role.externalId)) {
    const own = await activeRoles(reader, eq(GatewayProviderCredentialTable.organization_id, organizationId))
    if (!own.some((row) => savedRole(row.secret)?.externalId === role.externalId)) {
      return { status: 400, code: "external_id_not_issued", message: "OpenWork creates the external ID for each role. Copy the one shown in the provider form into the role's trust policy." }
    }
  }
  if (awsRoleSharingApproved(organizationId, role.roleArn)) return null
  const key = awsRoleKey(role.roleArn)
  const query = activeRoles(reader, and(
    ne(GatewayProviderCredentialTable.organization_id, organizationId),
    or(eq(GatewayProviderCredentialTable.aws_role_key, key), isNull(GatewayProviderCredentialTable.aws_role_key)),
  ))
  const others = await (options.lock ? query.for("share") : query)
  const taken = others.some((row) => {
    const other = savedRole(row.secret)
    return other !== null && awsRoleKey(other.roleArn) === key
  })
  return taken
    ? { status: 409, code: "aws_role_in_use", message: "Another OpenWork organization already uses this role. Create a separate role for this organization, or ask your OpenWork operator to approve sharing it." }
    : null
}

export async function claimAwsRole(tx: Transaction, organizationId: OrganizationId, secret: string): Promise<{ key: string } | { refusal: Refusal }> {
  const role = savedRole(secret)
  if (!role) return { refusal: INVALID_ROLE }
  const key = awsRoleKey(role.roleArn)
  await tx.insert(GatewayAwsRoleLockTable).values({ role_key: key }).onDuplicateKeyUpdate({ set: { role_key: key } })
  const refusal = await awsRoleRefusal(tx, organizationId, secret, { lock: true })
  return refusal ? { refusal } : { key }
}
