import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { readOrganizationAutomationSettings } from "@openwork/types/den/automation-settings"
import { desktopAppRestrictionsSchema, normalizeDesktopAppRestrictions } from "@openwork/types/den/desktop-app-restrictions"
import { desktopUpdateModeSchema } from "@openwork/types/den/desktop-policies"
import type { PermissionKey } from "@openwork/types/den/permissions"
import { z } from "zod"
import { normalizeOrganizationMetadata } from "../../organization-limits.js"
import { normalizeAllowedEmailDomains } from "../../orgs.js"
import { saveOrganizationAutomationSettings } from "../../routes/org/automation-settings.js"
import { updateOrganizationAction } from "../../routes/org/core.js"
import { permissionDeniedMessage } from "../../permissions/effective.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { defineConfigArea, type ConfigAreaContext, type ConfigItem } from "../area.js"
import { ConfigApplyError, applyWithSteps, configRouteContext, expectRouteOk, specObject, touches } from "./route-support.js"

const AREA = "settings.general"
const ITEM_NAME = "General settings"
const NATURAL_KEY = "organization"

const generalSpecSchema = z.object({
  allowedEmailDomains: z.array(z.string().min(1).max(255)).max(100).nullable(),
  allowedDesktopVersions: z.array(z.string().min(1).max(32)).max(200).nullable(),
  desktopUpdateMode: desktopUpdateModeSchema.optional(),
  automations: z.object({ desktop: z.boolean(), cloud: z.boolean() }).strict(),
  desktopAppRestrictions: desktopAppRestrictionsSchema.strict(),
}).strict()

type GeneralSpec = z.infer<typeof generalSpecSchema>

function sortedOrNull(values: readonly string[] | null | undefined): string[] | null {
  return values ? [...values].sort() : null
}

function sameList(left: readonly string[] | null, right: readonly string[] | null): boolean {
  if (left === null || right === null) return left === right
  return JSON.stringify(sortedOrNull(left)) === JSON.stringify(sortedOrNull(right))
}

async function requireActorPermission(ctx: ConfigAreaContext, key: PermissionKey) {
  const held = await resolvePermissionsForMember({
    organizationId: normalizeDenTypeId("organization", ctx.organizationId),
    memberId: normalizeDenTypeId("member", ctx.actor.memberId),
  })
  if (!held.has(key)) throw new ConfigApplyError("forbidden", permissionDeniedMessage(key), 403)
}

async function readSpec(ctx: ConfigAreaContext): Promise<GeneralSpec> {
  const [row] = await ctx.db
    .select({ allowedEmailDomains: OrganizationTable.allowedEmailDomains, metadata: OrganizationTable.metadata, desktopAppRestrictions: OrganizationTable.desktopAppRestrictions })
    .from(OrganizationTable)
    .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", ctx.organizationId)))
    .limit(1)
  if (!row) throw new ConfigApplyError("organization_not_found", "The organization no longer exists.", 404)
  const metadata = normalizeOrganizationMetadata(row.metadata).metadata
  const storedDomains = Array.isArray(row.allowedEmailDomains) ? row.allowedEmailDomains.filter((entry) => typeof entry === "string") : null
  return {
    allowedEmailDomains: sortedOrNull(normalizeAllowedEmailDomains(storedDomains).domains),
    allowedDesktopVersions: sortedOrNull(metadata.allowedDesktopVersions),
    desktopUpdateMode: metadata.desktopUpdateMode === "managed" ? "managed" : "in_app",
    automations: readOrganizationAutomationSettings(row.metadata),
    desktopAppRestrictions: normalizeDesktopAppRestrictions(row.desktopAppRestrictions),
  }
}

export const settingsGeneralArea = defineConfigArea({
  key: AREA,
  label: "General",
  path: ["Settings", "General"],
  specVersion: 1,
  specSchema: generalSpecSchema,
  dependsOn: [],
  deployments: ["cloud", "self_hosted"],
  viewPermission: "organization.update",
  managePermission: "organization.update",
  tables: ["organization"],
  naturalKeys: [{ label: "organization", get: () => NATURAL_KEY }],
  secretFields: [],
  transactional: false,
  protectedFromDelete: () => "Organization settings can't be deleted.",

  async exportItems(ctx): Promise<ConfigItem[]> {
    return [{ id: ctx.organizationId, name: ITEM_NAME, spec: await readSpec(ctx) }]
  },

  async readItems(ctx, ids): Promise<ConfigItem[]> {
    return ids.includes(ctx.organizationId) ? [{ id: ctx.organizationId, name: ITEM_NAME, spec: await readSpec(ctx) }] : []
  },

  async apply(ctx, op) {
    return applyWithSteps(async (log) => {
      await requireActorPermission(ctx, "organization.update")
      if (op.kind === "delete") throw new ConfigApplyError("not_deletable", "Organization settings can't be deleted.", 400)
      const next = generalSpecSchema.parse(specObject(op.item.spec))
      const current = await readSpec(ctx)
      const warnings: string[] = []
      const localId = ctx.organizationId
      const inScope = (path: string) => op.kind === "create" || touches(op.changes, path)

      const domainsChange = inScope("allowedEmailDomains") && !sameList(current.allowedEmailDomains, next.allowedEmailDomains)
      const versionsChange = inScope("allowedDesktopVersions") && !sameList(current.allowedDesktopVersions, next.allowedDesktopVersions)
      const mode = next.desktopUpdateMode
      const modeChange = mode !== undefined && inScope("desktopUpdateMode") && mode !== current.desktopUpdateMode
      if (domainsChange || versionsChange || modeChange) {
        const { c, payload } = await configRouteContext(ctx)
        if (modeChange) {
          await log.run({ action: "set", target: "desktopUpdateMode", detail: mode }, async () => {
            await expectRouteOk(await updateOrganizationAction(c, payload, { desktopUpdateMode: mode }), "Update desktop update mode")
          })
        }
        if (domainsChange) {
          await log.run({ action: "set", target: "allowedEmailDomains", detail: next.allowedEmailDomains?.join(", ") ?? "anyone" }, async () => {
            await expectRouteOk(await updateOrganizationAction(c, payload, { allowedEmailDomains: next.allowedEmailDomains }), "Update allowed email domains")
          })
        }
        if (versionsChange) {
          await log.run({ action: "set", target: "allowedDesktopVersions", detail: next.allowedDesktopVersions?.join(", ") ?? "every version" }, async () => {
            await expectRouteOk(await updateOrganizationAction(c, payload, { allowedDesktopVersions: next.allowedDesktopVersions }), "Update allowed desktop versions")
          })
        }
      }

      const automationChanges = {
        ...(inScope("automations.desktop") && current.automations.desktop !== next.automations.desktop ? { desktop: next.automations.desktop } : {}),
        ...(inScope("automations.cloud") && current.automations.cloud !== next.automations.cloud ? { cloud: next.automations.cloud } : {}),
      }
      if (Object.keys(automationChanges).length > 0) {
        const field = automationChanges.desktop !== undefined && automationChanges.cloud === undefined ? "automations.desktop"
          : automationChanges.cloud !== undefined && automationChanges.desktop === undefined ? "automations.cloud"
          : "automations"
        await log.run({ action: "set", target: field, detail: Object.entries(automationChanges).map(([kind, on]) => `${kind} ${on ? "on" : "off"}`).join(", ") }, async () => {
          const saved = await saveOrganizationAutomationSettings(normalizeDenTypeId("organization", ctx.organizationId), automationChanges)
          if (!saved.ok) throw new ConfigApplyError(saved.error, saved.message, 409)
        }, field)
      }

      if (inScope("desktopAppRestrictions") && JSON.stringify(normalizeDesktopAppRestrictions(next.desktopAppRestrictions)) !== JSON.stringify(current.desktopAppRestrictions)) {
        warnings.push("Desktop app restrictions are a legacy setting replaced by Desktop policies; they were not changed.")
      }
      return { localId, warnings }
    })
  },
})
