import { eq } from "@openwork-ee/den-db/drizzle"
import { ExtensionInstallationsTable as installs, OrganizationTable } from "@openwork-ee/den-db/schema"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { extensionAssigned, extensionManifest, verifyExtensionRelease, type ExtensionSessionChannelGrant } from "@openwork/types/extensions"
import { db } from "../db.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "../organization-metadata.js"
import { checkMemberPermission } from "../permissions/check.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { withPrimaryReads } from "../read-routing.js"
import type { CloudActor } from "../remote-sessions/cloud-actor.js"
import { adminReauthMaxAgeMs } from "../session-security-settings.js"
import { backendActions } from "./extension-backend.js"
import { atPin, currentPin, InstallationError } from "./extension-registry.js"
import { moduleAccess } from "./registry.js"

export async function extensionChannelAccess(actor: CloudActor, { memberId, pin }: ExtensionSessionChannelGrant, signal: AbortSignal): Promise<boolean> {
  if (memberId !== actor.memberId || signal.aborted) return false

  return withPrimaryReads(async () => {
    if (!await moduleAccess(actor)) return false
    const [row] = await db.$primary.select({
      manifest: installs.manifest, client: installs.client, audience: installs.audience, metadata: OrganizationTable.metadata,
    }).from(installs).innerJoin(OrganizationTable, eq(OrganizationTable.id, installs.organizationId))
      .where(atPin(actor, pin)).limit(1)
    if (!row?.client || !extensionAssigned(row.audience, memberId) ||
      ORGANIZATION_DELETION_METADATA_KEY in readOrganizationMetadata(row.metadata)) return false

    const manifest = extensionManifest.safeParse(row.manifest)
    if (!manifest.success || manifest.data.id !== pin.id || !manifest.data.sessions) return false
    const release = await verifyExtensionRelease({ ...manifest.data, client: row.client }, pin.digest).catch(() => null)
    if (!release?.client || !release.sessions) return false
    try {
      backendActions(release, actor.organizationId)
    } catch {
      return false
    }

    if (release.requiredPermissions.length) {
      const permissions = await resolvePermissionsForMember(actor)
      const maxAgeMs = adminReauthMaxAgeMs(row.metadata)
      if (!release.requiredPermissions.every(key => checkMemberPermission({ apiKey: null, session: null }, permissions, key, { maxAgeMs }).ok)) return false
    }

    return await currentPin(actor, pin).catch(error => {
      if (error instanceof InstallationError && error.status === 403) return false
      throw error
    }) && !signal.aborted
  })
}
