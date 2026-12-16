import { dashboardHost, type DashboardHost } from "../../_lib/dashboard-host";
import { getRequestOrgScope } from "../../_lib/org-scope";

type Invitation = { email: string; role: string; teamId: string };

// A host lives for one verified settings visit. Never put an address or role draft in a return URL.
const invitations = new WeakMap<DashboardHost, Invitation>();

export function saveBillingInvitation(draft: Invitation) {
  const host = dashboardHost();
  if (host) invitations.set(host, draft);
}

export function billingInvitation() {
  const host = dashboardHost();
  return host ? invitations.get(host) ?? null : null;
}

export function clearBillingInvitation() {
  const host = dashboardHost();
  if (host) invitations.delete(host);
}

export function watchBillingReturn(events: EventTarget, check: () => void) {
  const host = dashboardHost();
  const controller = new AbortController();
  events.addEventListener("focus", () => {
    if (host && getRequestOrgScope() === host.organizationId && dashboardHost() === host) check();
  }, { once: true, signal: controller.signal });
  return controller;
}

