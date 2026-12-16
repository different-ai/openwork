import { BILLING_RETURN_DESKTOP, parseBillingReturnTo, type BillingPlanSummary, type PlanCheckoutTier } from "@openwork/types/den/billing-plans";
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

type PlanReturn = { organizationId: string; tier: PlanCheckoutTier; path: string };
const planReturns = new WeakMap<object, PlanReturn>();

export function rememberPlanReturn(tier: PlanCheckoutTier | null, previous: BillingPlanSummary["tier"] | undefined, requested: string | null) {
  const host = dashboardHost();
  if (!host) return;
  const key = host.invitationVisit ?? host;
  planReturns.delete(key);
  const path = parseBillingReturnTo(requested);
  if (!tier || !previous || tier === previous || !path || path === BILLING_RETURN_DESKTOP || billingInvitation()) return;
  planReturns.set(key, { tier, path, organizationId: host.organizationId });
}

export function confirmedPlanReturn(plan: Pick<BillingPlanSummary, "tier" | "source"> | null, seatsActive: boolean) {
  const host = dashboardHost();
  if (!host || !seatsActive || plan?.source !== "stripe" || billingInvitation()) return null;
  const saved = planReturns.get(host.invitationVisit ?? host);
  if (!saved || saved.organizationId !== host.organizationId || saved.tier !== plan.tier || getRequestOrgScope() !== host.organizationId) return null;
  const { pathname, searchParams } = host.location();
  if (pathname !== "/dashboard/billing" || searchParams.has("addPeople") || searchParams.get("checkout") === "canceled") return null;
  if (searchParams.get("plan") !== saved.tier || searchParams.get("returnTo") !== saved.path) return null;
  return saved.path;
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

type Payment = PlanCheckoutTier | "seats" | "portal";
const payments = new WeakMap<object, Payment>();

export function beginPayment(expected: Payment) {
  const visit = invitationKey();
  if (visit) payments.set(visit, expected);
}

export function pendingPayment() {
  const visit = invitationKey();
  return visit ? payments.get(visit) ?? null : null;
}

export function reconcilePayment(plan: Pick<BillingPlanSummary, "tier" | "source"> | null, seatsActive: boolean, canceled = false) {
  const visit = invitationKey();
  const expected = visit && payments.get(visit);
  if (!visit || !expected) return false;
  const confirmed = expected === "portal" || (seatsActive &&
    (expected === "seats" || (plan?.tier === expected && plan.source === "stripe")));
  if (!confirmed && !canceled) return false;
  if (!confirmed) planReturns.delete(visit);
  payments.delete(visit);
  return true;
}
