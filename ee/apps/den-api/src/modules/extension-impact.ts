import { and, asc, eq, gt } from "@openwork-ee/den-db/drizzle"
import { ExtensionInstallationsTable as installs, ExtensionWorkspaceTable as spaces, ExtensionWorkspaceGuestTable as guests } from "@openwork-ee/den-db/schema"
import { reviewDescriptor } from "@openwork/module-host/backend"
import { extensionImpact, extensionManifest, recordCompatibility, type ExtensionImpactRequest } from "@openwork/types/extensions"
import { workspaceState } from "@openwork/types/extension-workspace"
import { db } from "../db.js"
import { normalizeActor, type Actor } from "./registry.js"

export async function reviewImpact(actor: Actor, id: string, request: ExtensionImpactRequest, signal: AbortSignal) {
  const { organizationId } = normalizeActor(actor)
  const { expectedRevision, expectedAudienceRevision, previousDigest, candidateDigest, workspaceFormats } = request
  const current = and(eq(installs.organizationId, organizationId), eq(installs.extensionId, id),
    eq(installs.revision, expectedRevision), eq(installs.audienceRevision, expectedAudienceRevision), eq(installs.digest, previousDigest))
  const result = await db.transaction(async tx => {
    const [installed] = await tx.select({ manifest: installs.manifest }).from(installs).where(current).limit(1)
    if (!installed || request.organizationId !== organizationId) return
    const manifest = extensionManifest.parse(installed.manifest)
    if (manifest.id !== id) return
    let workspaces = 0
    const records = { compatible: 0, incompatible: 0, unchecked: 0 }
    const invitations = { current: 0, ending: 0, expired: 0, ended: 0 }
    const now = Date.now()
    let after: string | undefined
    while (true) {
      signal.throwIfAborted()
      const batch = await tx.select({ id: spaces.workspaceId, state: spaces.state }).from(spaces).where(and(
        eq(spaces.organizationId, organizationId), eq(spaces.extensionId, id), after ? gt(spaces.workspaceId, after) : undefined,
      )).orderBy(asc(spaces.workspaceId)).limit(8)
      for (const space of batch) {
        workspaces++
        for (const row of workspaceState.parse(space.state).rows) {
          records[recordCompatibility(workspaceFormats, row.collection, row.data)]++
        }
        after = space.id
      }
      if (batch.length < 8) break
    }
    const links = await tx.select({ revision: guests.releaseRevision, expires: guests.expiresAt }).from(guests)
      .where(and(eq(guests.organizationId, organizationId), eq(guests.extensionId, id)))
    for (const link of links) {
      if (link.expires.getTime() <= now) invitations.expired++
      else if (link.revision !== expectedRevision) invitations.ended++
      else invitations.current++
    }
    if (candidateDigest !== previousDigest) invitations.ending = invitations.current
    const backend = manifest.backend && reviewDescriptor(manifest.backend.descriptor)
    return extensionImpact.parse({
      organizationId, id, expectedRevision, expectedAudienceRevision, previousDigest, candidateDigest,
      binding: backend && manifest.backend ? {
        name: manifest.backend.binding, descriptorDigest: backend.digest, tools: backend.tools,
      } : null, behaviorPermissions: manifest.behaviorPermissions,
      workspaces, records, invitations,
    })
  })
  if (!result) return
  const [active] = await db.$primary.select({ revision: installs.revision }).from(installs).where(current).limit(1)
  return active ? result : undefined
}
