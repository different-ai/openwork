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
