import { BILLING_RETURN_DESKTOP, parseBillingReturnTo } from "@openwork/types/den/billing-plans";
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

export function billingReturnPath(requested: string | null) {
  if (dashboardHost()?.desktop) return BILLING_RETURN_DESKTOP;
  const path = parseBillingReturnTo(requested);
  return path && path !== BILLING_RETURN_DESKTOP ? path : "/dashboard/billing";
}

export function billingProviderAddress(value: string | null) {
  if (!value) return null;
  const host = dashboardHost();
  if (!host) return value;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === "https:" && (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com"))) return url.href;
    const loopback = ["localhost", "127.0.0.1"];
    if (url.protocol === "http:" && loopback.includes(url.hostname) && loopback.includes(host.location().hostname)) return url.href;
  } catch {
    return null;
  }
  return null;
}

export function watchBillingReturn(events: EventTarget, check: () => void) {
  const host = dashboardHost();
  const controller = new AbortController();
  events.addEventListener("focus", () => {
    if (host && getRequestOrgScope() === host.organizationId && dashboardHost() === host) check();
  }, { once: true, signal: controller.signal });
  return controller;
}
