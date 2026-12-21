import { requestJson } from "../(den)/_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../(den)/_lib/org-scope";
import { disconnectApp, loadConnectedApps } from "../(den)/dashboard/_features/connected-apps/connected-apps-data";
import { grantExceedsApproval } from "./consent-scope-choices";

const GRANT_LOOKUP_TIMEOUT_MS = 10_000;

export async function endWiderGrant(input: { clientId: string; organizationId: string; approved: string }): Promise<boolean> {
  try {
    const apps = await loadConnectedApps(AbortSignal.timeout(GRANT_LOOKUP_TIMEOUT_MS));
    const wider = apps.filter((app) => app.clientId === input.clientId && app.organizationId === input.organizationId && grantExceedsApproval(app.scopes, input.approved));
    for (const app of wider) await disconnectApp(app.id);
    return true;
  } catch {
    return false;
  }
}

export function reportAccessControlsUsed(organizationId: string) {
  void requestJson("/v1/org/feature-usage", {
    method: "POST",
    headers: { [ORG_SCOPE_HEADER]: organizationId },
    body: JSON.stringify({ features: ["clientAccessControls"] }),
    keepalive: true,
  }, 10_000).catch(() => undefined);
}
