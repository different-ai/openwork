import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { OrganizationSandboxLinkTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import type { SandboxLink, SandboxLinkInput, SandboxLinkManager, SandboxRunnerLink } from "@openwork/types/den/sandbox-link"
import { db } from "../db.js"
import { env } from "../env.js"
import { normalizeSandboxLinkAddress } from "./address.js"

export type SandboxLinkOrganizationId = DenTypeId<"organization">
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Database = typeof db.$primary | Transaction
type SandboxLinkWriteError = "address_not_allowed" | "api_key_required" | "managed_by_config"
type SaveResult = { ok: true } | { error: SandboxLinkWriteError }
type RemoveResult = { ok: true } | { error: "managed_by_config" }
type OrganizationLinkView = { link: SandboxLink; managedBy: SandboxLinkManager }
type OrganizationLinkWithKey = { link: SandboxRunnerLink; managedBy: SandboxLinkManager }

const table = OrganizationSandboxLinkTable
const linkFields = {
  url: table.url,
  projectId: table.projectId,
  template: table.template,
  portMode: table.portMode,
  contractCommit: table.contractCommit,
}

export async function readOrganizationSandboxLink(organizationId: SandboxLinkOrganizationId): Promise<OrganizationLinkView | null> {
  const [row] = await db.$primary.select({ ...linkFields, updatedAt: table.updatedAt, managedBy: table.managedBy })
    .from(table).where(eq(table.organizationId, organizationId)).limit(1)
  if (!row) return null
  const { managedBy, updatedAt, ...link } = row
  return { managedBy, link: { ...link, updatedAt: updatedAt.toISOString(), hasApiKey: true } }
}

export async function readOrganizationSandboxLinkWithKey(organizationId: SandboxLinkOrganizationId): Promise<OrganizationLinkWithKey | null> {
  const [row] = await db.$primary.select({ ...linkFields, apiKey: table.encryptedApiKey, managedBy: table.managedBy })
    .from(table).where(eq(table.organizationId, organizationId)).limit(1)
  if (!row) return null
  const { contractCommit, managedBy, ...link } = row
  return { managedBy, link: { ...link, ...(contractCommit === null ? {} : { contractCommit }) } }
}

export async function readSandboxLinkKeyForAddress(organizationId: SandboxLinkOrganizationId, url: string): Promise<string | undefined> {
  const [row] = await db.$primary.select({ apiKey: table.encryptedApiKey }).from(table)
    .where(and(eq(table.organizationId, organizationId), sql`CAST(${table.url} AS BINARY) = CAST(${url} AS BINARY)`)).limit(1)
  return row?.apiKey
}

async function lockOrganization(tx: Transaction, organizationId: SandboxLinkOrganizationId): Promise<boolean> {
  const [row] = await tx.select({ id: OrganizationTable.id }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId)).for("update")
  return Boolean(row)
}

async function saveSandboxLink(
  organizationId: SandboxLinkOrganizationId,
  updatedByOrgMemberId: DenTypeId<"member"> | null,
  managedBy: SandboxLinkManager,
  input: SandboxLinkInput,
): Promise<SaveResult> {
  const url = await normalizeSandboxLinkAddress(input.url, env.allowPrivateMcpUrls)
  return db.transaction(async (tx) => {
    if (!await lockOrganization(tx, organizationId)) throw new Error("The organization no longer exists.")
    const filter = eq(table.organizationId, organizationId)
    const [current] = await tx.select({ url: table.url, managedBy: table.managedBy }).from(table).where(filter).for("update")
    if (managedBy === "admin" && current?.managedBy === "config") return { error: "managed_by_config" }
    if (url === null) return { error: "address_not_allowed" }
    if (input.apiKey === undefined && current?.url !== url) return { error: "api_key_required" }
    const values = {
      url, projectId: input.projectId, template: input.template, portMode: input.portMode ?? "native",
      contractCommit: input.contractCommit ?? null, managedBy, updatedByOrgMemberId,
    }
    if (input.apiKey === undefined) {
      await tx.update(table).set(values).where(filter)
    } else {
      const withKey = { ...values, encryptedApiKey: input.apiKey }
      if (current) await tx.update(table).set(withKey).where(filter)
      else await tx.insert(table).values({ organizationId, ...withKey })
    }
    return { ok: true }
  })
}

export function saveAdminSandboxLink(
  organizationId: SandboxLinkOrganizationId,
  memberId: DenTypeId<"member">,
  input: SandboxLinkInput,
): Promise<SaveResult> {
  return saveSandboxLink(organizationId, memberId, "admin", input)
}

export function saveConfigSandboxLink(
  organizationId: SandboxLinkOrganizationId,
  input: SandboxLinkInput,
  memberId: DenTypeId<"member"> | null = null,
): Promise<SaveResult> {
  return saveSandboxLink(organizationId, memberId, "config", input)
}

export async function deleteOrganizationSandboxLink(database: Database, organizationId: SandboxLinkOrganizationId): Promise<void> {
  await database.delete(table).where(eq(table.organizationId, organizationId))
}

export async function removeAdminSandboxLink(organizationId: SandboxLinkOrganizationId): Promise<RemoveResult> {
  return db.transaction(async (tx) => {
    if (!await lockOrganization(tx, organizationId)) return { ok: true }
    const [current] = await tx.select({ managedBy: table.managedBy }).from(table).where(eq(table.organizationId, organizationId)).for("update")
    if (current?.managedBy === "config") return { error: "managed_by_config" }
    if (current) await deleteOrganizationSandboxLink(tx, organizationId)
    return { ok: true }
  })
}

export async function removeConfigSandboxLink(organizationId: SandboxLinkOrganizationId): Promise<void> {
  await db.transaction(async (tx) => {
    if (await lockOrganization(tx, organizationId)) await deleteOrganizationSandboxLink(tx, organizationId)
  })
}
