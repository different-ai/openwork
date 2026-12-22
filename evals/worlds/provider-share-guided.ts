import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { providerShareInvite } from "./provider-share-invite.ts";

/** The provider sharing world (exact provider search and guided sharing are GA). */
export async function providerShareGuided(seed: Seed) {
  return providerShareInvite(seed);
}
