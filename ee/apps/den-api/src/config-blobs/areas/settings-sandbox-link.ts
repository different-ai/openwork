import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { isConfigSecret } from "@openwork/types/den/config-blobs"
import { sandboxLinkInputSchema } from "@openwork/types/den/sandbox-link"
import { env } from "../../env.js"
import { normalizeSandboxLinkAddress, parseSandboxLinkAddress } from "../../sandbox-link/address.js"
import { readOrganizationSandboxLink, removeConfigSandboxLink, saveConfigSandboxLink } from "../../sandbox-link/store.js"
import { defineConfigArea, type ConfigAreaContext, type ConfigItem } from "../area.js"
import { ORG_SINGLETON_NATURAL_KEY, readSingleton, requireActorPermission } from "./org-singleton.js"
import { ConfigApplyError, applyWithSteps, resolvedSecret, secretPlaceholder, secretWrite, specSecretSchema } from "./route-support.js"

const AREA = "settings.sandbox-link"
const NAME = "Where sandboxes run"
const ADDRESS_NOT_ALLOWED = "Enter an allowed HTTPS address without credentials, a query, or a fragment."
const KEY_REQUIRED = "Provide a project key for this address."
const ADDRESS_CHANGED = "Provide a new project key when changing the sandbox address."
const KEY_INVALID = "The project key must be between 1 and 512 characters after trimming."

const fields = sandboxLinkInputSchema.omit({ apiKey: true }).extend({
  portMode: sandboxLinkInputSchema.shape.portMode.removeDefault(),
  contractCommit: sandboxLinkInputSchema.shape.contractCommit.unwrap(),
})

async function exportItems(ctx: ConfigAreaContext): Promise<ConfigItem[]> {
  const current = await readOrganizationSandboxLink(normalizeDenTypeId("organization", ctx.organizationId))
  if (!current) return []
  const { url, projectId, template, portMode, contractCommit, hasApiKey } = current.link
  return [{
    id: ctx.organizationId,
    name: NAME,
    spec: { url, projectId, template, portMode, contractCommit, apiKey: secretPlaceholder(AREA, ctx.organizationId, "apiKey", hasApiKey) },
  }]
}

export const settingsSandboxLinkArea = defineConfigArea({
  key: AREA,
  label: NAME,
  path: ["Settings", NAME],
  specVersion: 1,
  specSchema: fields.extend({ apiKey: specSecretSchema }),
  dependsOn: [],
  deployments: ["cloud", "self_hosted"],
  feature: "sandboxLink",
  viewPermission: "computers.view",
  managePermission: "organization.update",
  tables: ["organization_sandbox_link"],
  naturalKeys: [ORG_SINGLETON_NATURAL_KEY],
  uniqueFields: [{ label: "organization", get: () => "organization" }],
  secretFields: ["apiKey"],
  redactCredentials(spec) {
    if (isConfigSecret(spec.apiKey) && !specSecretSchema.safeParse(spec.apiKey).success) {
      return { spec: { ...spec, apiKey: null }, problems: ["apiKey must be a secret placeholder. Use the inputs step to enter a project key."] }
    }
    return { spec, problems: [] }
  },
  informationalName: true,
  transactional: false,
  comparableSpec(spec) {
    if (typeof spec.url !== "string") return spec
    const url = parseSandboxLinkAddress(spec.url, env.allowPrivateMcpUrls)
    return url === null ? spec : { ...spec, url }
  },
  irreversible(op) {
    if (op.kind === "delete") return ["The stored project key is deleted. Provide it again to restore this link."]
    if (op.kind === "update" && op.secretPaths.includes("apiKey")) {
      return ["The stored project key is replaced. The previous key can't be restored from this export."]
    }
    return []
  },

  async preflight(_ctx, op, info) {
    if (op.kind === "delete") return null
    const raw = op.item.spec.url
    if (typeof raw !== "string") return { block: ADDRESS_NOT_ALLOWED }
    const url = await normalizeSandboxLinkAddress(raw, env.allowPrivateMcpUrls)
    if (url === null) return { block: ADDRESS_NOT_ALLOWED }
    const decision = info.secrets.find((secret) => secret.field === "apiKey")?.decision
    if (decision === "value" || decision === "env") return null
    if (op.kind === "update" && url !== op.previous.spec.url) return { block: ADDRESS_CHANGED }
    if (op.kind === "create" || decision === "unset") return { block: KEY_REQUIRED }
    return null
  },

  exportItems,
  readItems: (ctx, ids) => readSingleton(ctx, ids, exportItems),

  async apply(ctx, op) {
    return applyWithSteps(async (log) => {
      await requireActorPermission(ctx, "organization.update")
      const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
      if (op.kind === "delete") {
        await log.run({ action: "delete", target: "sandboxLink" }, () => removeConfigSandboxLink(organizationId))
        return { localId: organizationId }
      }
      const { apiKey: secret, ...spec } = op.item.spec
      const next = fields.parse(spec)
      const key = secretWrite(resolvedSecret(secret, "apiKey"))
      if (key === null || (key === undefined && op.kind === "create")) throw new ConfigApplyError("api_key_required", KEY_REQUIRED, 400, "apiKey")
      const apiKey = sandboxLinkInputSchema.shape.apiKey.safeParse(key)
      if (!apiKey.success) throw new ConfigApplyError("invalid_project_key", KEY_INVALID, 400, "apiKey")
      if (op.kind === "update" && key === undefined && !op.changes.some((change) => change.path !== "key")) return { localId: organizationId }
      const memberId = normalizeDenTypeId("member", ctx.actor.memberId)
      await log.run({ action: op.kind === "create" ? "create" : "set", target: "sandboxLink" }, async () => {
        const saved = await saveConfigSandboxLink(organizationId, { ...next, apiKey: apiKey.data }, memberId).catch(() => {
          throw new ConfigApplyError("save_failed", "The sandbox link could not be saved.")
        })
        if ("ok" in saved) return
        if (saved.error === "address_not_allowed") throw new ConfigApplyError(saved.error, ADDRESS_NOT_ALLOWED, 400, "url")
        if (saved.error === "api_key_required") throw new ConfigApplyError(saved.error, op.kind === "create" ? KEY_REQUIRED : ADDRESS_CHANGED, 400, "apiKey")
        throw new ConfigApplyError(saved.error, "The sandbox link could not be saved.")
      })
      return { localId: organizationId }
    })
  },
})
