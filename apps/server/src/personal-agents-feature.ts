import { createOrganizationFeatureLookup } from "./organization-feature-lookup.js";

type DenFetch = Parameters<typeof createOrganizationFeatureLookup>[0];

export function createPersonalAgentsFeatureLookup(fetchDen: DenFetch, now?: () => number) {
  return createOrganizationFeatureLookup(fetchDen, "personalAgents", now);
}
