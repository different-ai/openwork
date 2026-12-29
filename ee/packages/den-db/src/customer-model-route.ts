import { and, eq, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { ExtensionManifest } from "@openwork/types/extensions"
import type { FeatureDatabase } from "./organization-features"
import {
  GatewayCredentialSetTable as sets,
  GatewayModelGroupModelTable as links,
  GatewayModelGroupTable as groups,
  GatewayProviderAccessTable as grants,
  GatewayProviderCredentialTable as keys,
  GatewayProviderModelTable as models,
  GatewayProviderTable as providers,
} from "./schema/inference-providers"
import { SandboxOrganizationTable as sandbox } from "./schema/sandbox-organizations"

type ReviewedRoute = NonNullable<ExtensionManifest["modelRoute"]>

// Re-read the live route, never its secret. An org credential can also be
// platform-sponsored. A sandbox without a known sponsor set is ambiguous.
export async function customerModelRoute(database: FeatureDatabase, organizationId: string, route: ReviewedRoute) {
  if (route.endpoint !== "https://api.openai.com/v1/responses" || route.modelId !== "gpt-6.3-astra") return
  const org = normalizeDenTypeId("organization", organizationId)
  const provider = normalizeDenTypeId("inferenceProvider", route.gatewayProviderId)
  const group = normalizeDenTypeId("gatewayModelGroup", route.modelGroupId)
  const set = normalizeDenTypeId("gatewayCredentialSet", route.credentialSetId)
  const [row] = await database.select({
    provider: { provider_id: providers.provider_id, provider_config: providers.provider_config, settings: providers.settings },
    model: { model_id: models.model_id, model_config: models.model_config },
    profile: groups.profile,
  }).from(providers)
    .innerJoin(groups, and(eq(groups.gateway_provider_id, providers.id), eq(groups.id, group)))
    .innerJoin(links, eq(links.model_group_id, groups.id))
    .innerJoin(models, and(eq(models.id, links.gateway_provider_model_id), eq(models.gateway_provider_id, providers.id)))
    .innerJoin(sets, and(eq(sets.gateway_provider_id, providers.id), eq(sets.id, set)))
    .innerJoin(grants, and(eq(grants.gateway_provider_id, providers.id), eq(grants.model_group_id, groups.id),
      eq(grants.credential_set_id, sets.id)))
    .innerJoin(keys, and(eq(keys.gateway_provider_id, providers.id), eq(keys.credential_set_id, sets.id),
      eq(keys.organization_id, providers.organization_id)))
    .leftJoin(sandbox, eq(sandbox.organizationId, providers.organization_id))
    .where(and(
      eq(providers.organization_id, org), eq(providers.id, provider), eq(providers.provider_id, "openai"),
      eq(providers.status, "active"), eq(groups.status, "active"), isNull(groups.profile), eq(models.model_id, route.modelId),
      eq(sets.status, "active"), eq(sets.credential_mode, "org"), isNotNull(sets.created_by_org_membership_id),
      eq(keys.status, "active"), eq(keys.subject, "org"), isNull(keys.org_membership_id),
      inArray(keys.kind, ["api_key", "api_key_map"]), or(isNull(keys.expires_at), gt(keys.expires_at, new Date())),
      or(isNull(sandbox.id), ne(sandbox.sponsoredSetId, sets.id)),
    )).limit(1)
  return row
}
