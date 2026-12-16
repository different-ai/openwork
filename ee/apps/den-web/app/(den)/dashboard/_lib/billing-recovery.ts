import { dashboardHost } from "../../_lib/dashboard-host";
import { getRequestOrgScope } from "../../_lib/org-scope";

type Invitation = { email: string; role: string; teamId: string };

const invitations = new WeakMap<object, Invitation>();

function invitationKey() {
  const host = dashboardHost();
  return host?.invitationVisit ?? host;
}

export function saveBillingInvitation(draft: Invitation) {
  const visit = invitationKey();
  if (visit) invitations.set(visit, draft);
}

export function billingInvitation() {
  const visit = invitationKey();
  return visit ? invitations.get(visit) ?? null : null;
}

export function clearBillingInvitation() {
  const visit = invitationKey();
  if (visit) invitations.delete(visit);
}

export function watchBillingReturn(events: EventTarget, check: () => void) {
  const host = dashboardHost();
  const controller = new AbortController();
  events.addEventListener("focus", () => {
    if (host && getRequestOrgScope() === host.organizationId && dashboardHost() === host) check();
  }, { once: true, signal: controller.signal });
  return controller;
}
