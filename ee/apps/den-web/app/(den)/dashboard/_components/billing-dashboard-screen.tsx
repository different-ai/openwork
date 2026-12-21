"use client";

import { useQueryClient } from "@tanstack/react-query";
import { forgetBilling, readBillingSummary } from "../_lib/billing-reads";
import { beginPayment, pendingPayment, reconcilePayment, billingInvitation, billingProviderAddress, billingReturnPath, confirmedPlanReturn, rememberPlanReturn, watchBillingReturn } from "../_lib/billing-recovery";
import { dashboardLocation, isAppDashboard, openDashboardUrl, replaceDashboardLocation } from "../../_lib/dashboard-host";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, CreditCard, LockKeyhole, RefreshCw } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import { DenActionList, DenActionRow } from "../../_components/ui/action-row";
import { DenBadge } from "../../_components/ui/badge";
import { DenCard } from "../../_components/ui/card";
import { DenLineItemRow, DenMarkTile } from "../../_components/ui/line-item-row";
import { DenNotice } from "../../_components/ui/notice";
import { DenSectionHeader } from "../../_components/ui/section-header";
import { DenUsageMeter } from "../../_components/ui/usage-meter";
import { formatMoneyMinor, formatSubscriptionStatus, getErrorMessage, getRequestError, requestJson } from "../../_lib/den-flow";
import { DashboardPageTemplate } from "../../_components/ui/dashboard-page-template";
import { getAiGatewayProvidersRoute, getBillingInvoicesRoute, getInferenceRoute, getMembersRoute, getOrgAccessFlags, getWebRoute, permissionLockReason } from "../../_lib/den-org";
import {
  BILLING_RETURN_DESKTOP,
  billingNotConfiguredMessage,
  changePlan,
  checkoutReturnLabel,
  isBillingNotConfiguredError,
  parseBillingPlans,
  parseBillingReturnTo,
  requestedPlanFromSearch,
  parseBillingPlanSummary,
  peopleLabel,
  PLAN_MAX_ADD_PEOPLE,
  startCheckout,
  type BillingPlans,
  type BillingPlanSummary,
  type PlanChangePreview,
  type PlanCheckoutTier,
} from "../../_lib/billing-checkout";
import { BillingPlanCard } from "./billing-plan-card";
import { BillingPlanSwitchDialog } from "./billing-plan-switch-dialog";
import { planName, planUsageLabel } from "../../_lib/plan-display";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";
import { useDenFlow } from "../../_providers/den-flow-provider";
import {
  getOpenWorkWebQuantityDescription,
  getOpenWorkWebQuantityExplanation,
  openWorkWebCountsPendingInvitations,
  parseStripeWebBilling,
  type StripeWebBilling,
} from "../_lib/stripe-web-billing";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";

type StripeBilling = {
  configured: boolean;
  priceId: string | null;
  unitAmount: number;
  currency: string;
  interval: string;
  memberCount: number;
  hasActiveSubscription: boolean;
  subscription: {
    status: string;
    quantity: number;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  seats: StripeSeatBilling;
  web: StripeWebBilling | null;
  plan: BillingPlanSummary | null;
  plans: BillingPlans | null;
};

type StripeSeatBilling = {
  configured: boolean;
  priceId: string | null;
  unitAmount: number;
  currency: string;
  interval: string;
  freeSeatCount: number;
  billableSeatCount: number;
  hasActiveSubscription: boolean;
  subscription: {
    status: string;
    quantity: number;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
};

function parseStripeBilling(payload: unknown): StripeBilling | null {
  if (!payload || typeof payload !== "object" || !("billing" in payload)) return null;
  const billing = (payload as { billing?: unknown }).billing;
  if (!billing || typeof billing !== "object" || !("stripe" in billing)) return null;
  const stripe = (billing as { stripe?: unknown }).stripe;
  if (!stripe || typeof stripe !== "object") return null;
  const value = stripe as Partial<StripeBilling>;
  const seats = value.seats && typeof value.seats === "object" ? value.seats as Partial<StripeSeatBilling> : null;
  if (
    typeof value.unitAmount !== "number" ||
    typeof value.currency !== "string" ||
    typeof value.interval !== "string" ||
    typeof value.memberCount !== "number" ||
    typeof seats?.unitAmount !== "number" ||
    typeof seats.currency !== "string" ||
    typeof seats.interval !== "string" ||
    typeof seats.freeSeatCount !== "number" ||
    typeof seats.billableSeatCount !== "number"
  ) return null;
  return {
    configured: value.configured === true,
    priceId: typeof value.priceId === "string" ? value.priceId : null,
    unitAmount: value.unitAmount,
    currency: value.currency,
    interval: value.interval,
    memberCount: value.memberCount,
    hasActiveSubscription: value.hasActiveSubscription === true,
    subscription: value.subscription && typeof value.subscription === "object"
      ? {
          status: typeof value.subscription.status === "string" ? value.subscription.status : "unknown",
          quantity: typeof value.subscription.quantity === "number" ? value.subscription.quantity : 0,
          currentPeriodEnd: typeof value.subscription.currentPeriodEnd === "string" ? value.subscription.currentPeriodEnd : null,
          cancelAtPeriodEnd: value.subscription.cancelAtPeriodEnd === true,
        }
      : null,
    seats: {
      configured: seats?.configured === true,
      priceId: typeof seats?.priceId === "string" ? seats.priceId : null,
      unitAmount: seats.unitAmount,
      currency: seats.currency,
      interval: seats.interval,
      freeSeatCount: seats.freeSeatCount,
      billableSeatCount: seats.billableSeatCount,
      hasActiveSubscription: seats?.hasActiveSubscription === true,
      subscription: seats?.subscription && typeof seats.subscription === "object"
        ? {
            status: typeof seats.subscription.status === "string" ? seats.subscription.status : "unknown",
            quantity: typeof seats.subscription.quantity === "number" ? seats.subscription.quantity : 0,
            currentPeriodEnd: typeof seats.subscription.currentPeriodEnd === "string" ? seats.subscription.currentPeriodEnd : null,
            cancelAtPeriodEnd: seats.subscription.cancelAtPeriodEnd === true,
          }
        : null,
    },
    web: parseStripeWebBilling(payload),
    plan: parseBillingPlanSummary(payload),
    plans: parseBillingPlans(payload),
  };
}

function NotSoldBadge({ short = false }: { short?: boolean }) {
  return <DenBadge tone="neutral" icon={LockKeyhole}>{short ? "Not sold" : "Not sold on this deployment"}</DenBadge>;
}

function requestedAddPeopleFromUrl(): number | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(dashboardLocation().search).get("addPeople");
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return value <= PLAN_MAX_ADD_PEOPLE ? value : null;
}

function requestedPlanFromUrl(): PlanCheckoutTier | null {
  if (typeof window === "undefined") return null;
  return requestedPlanFromSearch(dashboardLocation().search);
}

function requestedReturnToFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const returnTo = parseBillingReturnTo(new URLSearchParams(dashboardLocation().search).get("returnTo"));
  return returnTo && returnTo !== BILLING_RETURN_DESKTOP ? returnTo : null;
}

function checkoutOutcomeFromUrl(): "complete" | "canceled" | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(dashboardLocation().search).get("checkout");
  return value === "complete" || value === "canceled" ? value : null;
}

const STRIPE_RETURN_POLL_ATTEMPTS = 20;
const STRIPE_RETURN_POLL_INTERVAL_MS = 3000;

function formatBillingDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function BillingStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[16px] border border-gray-200 bg-white px-4 py-3.5">
      <p className="text-[13px] text-gray-500">{label}</p>
      <p className="mt-0.5 text-[20px] font-semibold tracking-[-0.02em] text-gray-950">{value}</p>
    </div>
  );
}

export function BillingDashboardScreen() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { runtimeConfig, runtimeConfigLoaded, sessionHydrated, user } = useDenFlow();
  const { activeOrg, orgContext, runReauthableAction, refreshOrgData } = useOrgDashboard();
  const activeOrgId = orgContext?.organization.id ?? null;
  const [stripeBillingValue, setStripeBillingValue] = useState<StripeBilling | null>(null);
  const [stripeBillingOrgId, setStripeBillingOrgId] = useState<string | null>(null);
  const [stripeBusy, setStripeBusy] = useState(false);
  const [stripeActionBusy, setStripeActionBusy] = useState<"seat-checkout" | "plan-checkout" | "plan-switch" | "portal" | null>(null);
  const [planNotSold, setPlanNotSold] = useState<PlanCheckoutTier[]>([]);
  const [checkoutPlan, setCheckoutPlan] = useState<PlanCheckoutTier | null>(null);
  const [switchPlan, setSwitchPlan] = useState<PlanCheckoutTier | null>(null);
  const [requestedAddPeople, setRequestedAddPeople] = useState<number | null>(null);
  const [requestedPlan, setRequestedPlan] = useState<PlanCheckoutTier | null>(null);
  const [requestedReturnTo, setRequestedReturnTo] = useState<string | null>(null);
  const [checkoutOutcome, setCheckoutOutcome] = useState<"complete" | "canceled" | null>(null);
  const [stripeError, setStripeError] = useState<string | null>(null);
  const [stripeReturnChecking, setStripeReturnChecking] = useState(false);
  const currentOrgIdRef = useRef(activeOrgId);
  const billingRequestIdRef = useRef(0);
  const actionPending = useRef(false);
  const active = useRef(false);
  const paymentReturn = useRef<AbortController | null>(null);
  const [awaitingPayment, setAwaitingPayment] = useState(() => pendingPayment() !== null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const checkingPayment = useRef(false);
  const invitation = billingInvitation();
  currentOrgIdRef.current = activeOrgId;
  const stripeBilling = stripeBillingOrgId === activeOrgId ? stripeBillingValue : null;

  const access = getOrgAccessFlags(
    orgContext?.currentMember.role ?? "member",
    orgContext?.currentMember.isOwner ?? false,
    orgContext?.currentMember.permissions,
  );
  const canManageBillingSettings = access.canManageBilling;
  const canOpenPortal = access.canOpenBillingPortal;
  const canViewInvoices = access.canViewInvoices;
  const billingLockNotice = [
    canManageBillingSettings ? null : `Starting a subscription is locked. ${permissionLockReason("billing.manage")}`,
    canOpenPortal ? null : `Payment details and cancelling are locked. ${permissionLockReason("billing_portal.use")}`,
  ].filter((line): line is string => line !== null).join(" ");

  async function refreshStripeBilling(quiet = false, reason: "mount" | "refresh" = "refresh") {
    const expectedOrgId = activeOrgId;
    if (!expectedOrgId) return null;
    const requestId = billingRequestIdRef.current + 1;
    billingRequestIdRef.current = requestId;
    setStripeBusy(true);
    if (!quiet) setStripeError(null);
    try {
      const parsed = await readBillingSummary(queryClient, reason, async (signal) => {
        const { response, payload } = await requestJson(
          isAppDashboard() ? "/v1/billing?includePortalUrl=false" : "/v1/billing",
          { method: "GET", signal, headers: { [ORG_SCOPE_HEADER]: expectedOrgId } },
          12000,
        );
        if (!response.ok) throw new Error(getErrorMessage(payload, `Billing lookup failed (${response.status}).`));
        const value = parseStripeBilling(payload);
        if (!value) throw new Error("Billing response was incomplete.");
        return value;
      });
      if (currentOrgIdRef.current !== expectedOrgId || billingRequestIdRef.current !== requestId) return null;
      setStripeBillingValue(parsed);
      setStripeBillingOrgId(expectedOrgId);
      return parsed;
    } catch (error) {
      if (!quiet && currentOrgIdRef.current === expectedOrgId && billingRequestIdRef.current === requestId) {
        setStripeError(error instanceof Error ? error.message : "Could not load billing details.");
      }
      return null;
    } finally {
      if (currentOrgIdRef.current === expectedOrgId && billingRequestIdRef.current === requestId) setStripeBusy(false);
    }
  }

  useEffect(() => {
    if (!sessionHydrated || !user) return;
    active.current = true;
    if (pendingPayment()) void checkPayment();
    else void refreshStripeBilling(false, "mount");
    return () => {
      active.current = false;
      paymentReturn.current?.abort();
    };
  }, [sessionHydrated, user?.id, activeOrgId]);

  function watchPayment() {
    paymentReturn.current?.abort();
    paymentReturn.current = watchBillingReturn(window, () => void checkPayment());
  }

  async function checkPayment(canceled = false) {
    if (checkingPayment.current) return;
    checkingPayment.current = true;
    paymentReturn.current?.abort();
    try {
      const billing = await refreshStripeBilling();
      if (!active.current || currentOrgIdRef.current !== activeOrgId || !billing) return;
      if (!reconcilePayment(billing.plan, billing.seats.hasActiveSubscription, canceled)) {
        setUnconfirmed(true);
        return;
      }
      setAwaitingPayment(false);
      setUnconfirmed(false);
      await refreshOrgData();
    } catch (error) {
      setStripeError(error instanceof Error ? error.message : "Could not refresh your subscription.");
    } finally {
      checkingPayment.current = false;
      if (active.current && currentOrgIdRef.current === activeOrgId && pendingPayment()) watchPayment();
    }
  }

  function openPayment(url: string, expected: PlanCheckoutTier | "seats" | "portal") {
    if (!active.current || currentOrgIdRef.current !== activeOrgId) return;
    const destination = billingProviderAddress(url);
    if (!destination) throw new Error("Could not verify the payment page address.");
    openDashboardUrl(destination);
    if (!isAppDashboard()) return;
    beginPayment(expected);
    rememberPlanReturn(expected === "portal" || expected === "seats" ? null : expected, stripeBilling?.plan?.tier, requestedReturnTo);
    forgetBilling(queryClient);
    setUnconfirmed(false);
    setAwaitingPayment(true);
    watchPayment();
  }

  useEffect(() => {
    setRequestedAddPeople(requestedAddPeopleFromUrl());
    setRequestedPlan(requestedPlanFromUrl());
    setRequestedReturnTo(requestedReturnToFromUrl());
    if (!isAppDashboard()) setCheckoutOutcome(checkoutOutcomeFromUrl());
  }, []);

  useEffect(() => {
    if (isAppDashboard() || !sessionHydrated || !user || typeof window === "undefined") return;

    const params = new URLSearchParams(dashboardLocation().search);
    if (params.get("stripe_checkout") !== "seat") return;
    const sessionId = params.get("session_id")?.trim() ?? "";

    let cancelled = false;
    let attempts = 0;
    setStripeReturnChecking(true);

    async function pollSeatSubscription() {
      attempts += 1;
      if (attempts === 1 && sessionId) {
        try {
          await runReauthableAction("stripe-checkout-sync", async () => {
            const { response, payload } = await requestJson(
              "/v1/billing/stripe/checkout/sync",
              { method: "POST", body: JSON.stringify({ sessionId }) },
              12000,
            );
            if (!response.ok) {
              setStripeError(getErrorMessage(payload, `Checkout sync failed (${response.status}).`));
            }
          });
        } catch (error) {
          if (!cancelled) {
            setStripeError(error instanceof Error ? error.message : "Could not sync the checkout session.");
          }
        }
      }
      const billing = await refreshStripeBilling(true);
      if (cancelled) return;

      if (billing?.seats.hasActiveSubscription || attempts >= STRIPE_RETURN_POLL_ATTEMPTS) {
        setStripeReturnChecking(false);
        const url = new URL(dashboardLocation().href);
        url.searchParams.delete("stripe_checkout");
        url.searchParams.delete("session_id");
        replaceDashboardLocation(url);
        return;
      }

      window.setTimeout(() => void pollSeatSubscription(), STRIPE_RETURN_POLL_INTERVAL_MS);
    }

    void pollSeatSubscription();

    return () => {
      cancelled = true;
    };
  }, [sessionHydrated, user, orgContext?.organization.id]);

  async function startSeatCheckout() {
    if (!canManageBillingSettings) {
      setStripeError(permissionLockReason("billing.manage"));
      return;
    }

    if (actionPending.current || awaitingPayment) return;
    actionPending.current = true;
    setStripeError(null);
    try {
      await runReauthableAction("seat-checkout", async () => {
        setStripeActionBusy("seat-checkout");
        const { response, payload } = await requestJson(
          "/v1/billing/stripe/checkout",
          { method: "POST", body: JSON.stringify({ type: "seat" }) },
          12000,
        );
        if (!response.ok) throw getRequestError(payload, response, `Seat checkout failed (${response.status}).`);
        const url = payload && typeof payload === "object" && "url" in payload && typeof payload.url === "string" ? payload.url : null;
        if (!url) throw new Error("Seat checkout response did not include a URL.");
        openPayment(url, "seats");
      });
    } catch (error) {
      setStripeError(error instanceof Error ? error.message : "Could not start seat billing checkout.");
    } finally {
      actionPending.current = false;
      setStripeActionBusy(null);
    }
  }

  async function startPlanCheckout(plan: PlanCheckoutTier, addPeople: number) {
    if (!canManageBillingSettings) {
      setStripeError(permissionLockReason("billing.manage"));
      return;
    }

    if (actionPending.current || awaitingPayment) return;
    actionPending.current = true;
    setStripeError(null);
    setCheckoutPlan(plan);
    try {
      await runReauthableAction("plan-checkout", async () => {
        setStripeActionBusy("plan-checkout");
        const { url } = await startCheckout({ type: "plan", plan, addPeople, returnTo: billingReturnPath(requestedReturnTo) });
        openPayment(url, plan);
      });
    } catch (error) {
      if (isBillingNotConfiguredError(error)) setPlanNotSold((current) => [...current, plan]);
      else setStripeError(error instanceof Error ? error.message : `Could not start ${planName(plan)} checkout.`);
    } finally {
      actionPending.current = false;
      setStripeActionBusy(null);
      setCheckoutPlan(null);
    }
  }

  function openPlanSwitch(plan: PlanCheckoutTier) {
    if (!canManageBillingSettings) {
      setStripeError(permissionLockReason("billing.manage"));
      return;
    }
    setStripeError(null);
    setSwitchPlan(plan);
  }

  async function confirmPlanSwitch(preview: PlanChangePreview) {
    const { plan } = preview;
    try {
      await runReauthableAction("plan-switch", async () => {
        setStripeActionBusy("plan-switch");
        forgetBilling(queryClient);
        const result = await changePlan(preview);
        setSwitchPlan(null);
        if (isAppDashboard()) {
          if (!active.current || currentOrgIdRef.current !== activeOrgId) return;
          rememberPlanReturn(!result.pendingPayment && result.plan === plan ? plan : null, stripeBilling?.plan?.tier, requestedReturnTo);
          await refreshOrgData();
          if (!active.current || currentOrgIdRef.current !== activeOrgId) return;
        }
        if (result.pendingPayment) {
          setStripeError(`Stripe needs another payment step before ${planName(plan)} starts. Open Manage plan to finish it.`);
        } else if (result.plan !== plan) {
          setStripeError(`Your current plan is ${planName(result.plan)}. Refresh Billing to check the switch to ${planName(plan)} before trying again.`);
        } else if (requestedReturnTo && !isAppDashboard()) {
          router.push(requestedReturnTo);
          return;
        }
        await refreshStripeBilling(true);
      });
    } catch (error) {
      if (isBillingNotConfiguredError(error)) setPlanNotSold((current) => [...current, plan]);
      throw error;
    } finally {
      setStripeActionBusy(null);
    }
  }

  async function openStripePortal() {
    if (!canOpenPortal) {
      setStripeError(permissionLockReason("billing_portal.use"));
      return;
    }

    if (actionPending.current || awaitingPayment) return;
    actionPending.current = true;
    setStripeError(null);
    try {
      await runReauthableAction("billing-portal", async () => {
        setStripeActionBusy("portal");
        const { response, payload } = await requestJson("/v1/billing/stripe/portal", { method: "POST" }, 12000);
        if (!response.ok) throw getRequestError(payload, response, `Billing portal failed (${response.status}).`);
        const url = payload && typeof payload === "object" && "url" in payload && typeof payload.url === "string" ? payload.url : null;
        if (!url) throw new Error("Billing portal response did not include a URL.");
        openPayment(url, "portal");
      });
    } catch (error) {
      setStripeError(error instanceof Error ? error.message : "Could not open the billing portal.");
    } finally {
      actionPending.current = false;
      setStripeActionBusy(null);
    }
  }

  const stripePrice = stripeBilling ? formatMoneyMinor(stripeBilling.unitAmount, stripeBilling.currency) : null;
  const seatBilling = stripeBilling?.seats;
  const webBilling = stripeBilling?.web ?? null;
  const seatPrice = seatBilling ? formatMoneyMinor(seatBilling.unitAmount, seatBilling.currency) : null;
  const activeMemberCount = stripeBilling?.memberCount ?? 0;

  const aiConfigured = stripeBilling?.configured === true;
  const seatsConfigured = seatBilling?.configured === true;
  const webFeatureEnabled = runtimeConfigLoaded
    && orgContext?.capabilities.openworkWeb === true;
  const webConfigured = webBilling?.configured === true;

  const aiActive = stripeBilling?.hasActiveSubscription === true;
  const aiStatus = stripeBilling?.subscription?.status ?? null;
  const aiPaymentFailed = aiStatus === "past_due" || aiStatus === "unpaid";
  const aiChargeMinor = stripeBilling ? stripeBilling.unitAmount * activeMemberCount : 0;
  const aiChargeLabel = stripeBilling ? formatMoneyMinor(aiChargeMinor, stripeBilling.currency) : null;
  const aiRenewsOn = formatBillingDate(stripeBilling?.subscription?.currentPeriodEnd ?? null);
  const aiCancelling = stripeBilling?.subscription?.cancelAtPeriodEnd === true;

  const planSummary = stripeBilling?.plan ?? null;
  const planOffers = stripeBilling?.plans ?? null;
  const showPlanCard = planSummary !== null && planOffers !== null;
  const peopleSummary = planSummary ? planUsageLabel(planSummary) ?? peopleLabel(planSummary) : `${activeMemberCount} ${activeMemberCount === 1 ? "person" : "people"}`;
  const planActiveLabel = planSummary && planSummary.tier !== "free"
    ? `${planName(planSummary.tier)} is active for ${activeOrg?.name ?? "this workspace"}.`
    : null;

  const seatsActive = seatBilling?.hasActiveSubscription === true;
  const returnTo = confirmedPlanReturn(planSummary, seatsActive);
  const freeSeatCount = seatBilling?.freeSeatCount ?? 0;
  const billableSeatCount = seatBilling?.billableSeatCount ?? 0;
  const seatUnitAmount = seatBilling?.unitAmount ?? 0;
  const seatChargeMinor = !seatBilling
    ? 0
    : seatsActive && seatBilling.subscription
      ? seatUnitAmount * seatBilling.subscription.quantity
      : seatBilling.unitAmount * billableSeatCount;
  const seatChargeLabel = seatBilling ? formatMoneyMinor(seatChargeMinor, seatBilling.currency) : null;
  const freeSeatsLeft = Math.max(0, freeSeatCount - activeMemberCount);
  const seatInterval = seatBilling?.interval ?? "month";


  const webSubscription = webBilling?.subscription ?? null;
  const webCountsInvitations = openWorkWebCountsPendingInvitations(webBilling?.quantityDefinition);
  const webQuantityDefinition = webBilling?.quantityDefinition ?? null;
  const webSubscribed = Boolean(webSubscription);
  const webEligible = webBilling?.hasAccess === true;
  const webAccessSource = webBilling?.accessSource ?? null;
  const webComplimentary = webAccessSource === "complimentary";
  const webPrice = webBilling ? formatMoneyMinor(webBilling.unitAmount, webBilling.currency) : null;
  const webChargeMinor = webBilling?.expectedMonthlyTotal ?? 0;
  const webChargeLabel = webBilling ? formatMoneyMinor(webChargeMinor, webBilling.currency) : null;
  const webStatus = webSubscription?.status ?? null;
  const webCountsTowardTotal = !webComplimentary && webSubscribed && webStatus !== "canceled" && webStatus !== "expired" && webStatus !== "incomplete_expired";
  const webPaymentStatus = webSubscription?.paymentStatus ?? null;
  const webPaymentFailed = webPaymentStatus === "past_due" || webPaymentStatus === "unpaid" || webPaymentStatus === "payment_failed";
  const webRenewsOn = formatBillingDate(webSubscription?.currentPeriodEnd ?? null);
  const webCancelling = webSubscription?.cancelAtPeriodEnd === true;
  const webQuantityCurrent = webSubscription ? webSubscription.quantity === webBilling?.quantity : true;

  const totalMinor = (aiActive ? aiChargeMinor : 0) + (seatsActive ? seatChargeMinor : 0) + (webFeatureEnabled && webCountsTowardTotal ? webChargeMinor : 0);
  const totalLabel = stripeBilling ? formatMoneyMinor(totalMinor, stripeBilling.currency) : null;

  const membersRoute = getMembersRoute(activeOrg?.slug);
  const goToMembers = () => {
    openDashboardUrl(membersRoute);
  };

  return (
    <div data-testid="stripe-billing-screen">
      <DashboardPageTemplate
        icon={CreditCard}
        title="Billing"
        description={showPlanCard
          ? "Your plan and add-ons such as OpenWork Models are billed separately."
          : webFeatureEnabled
          ? webComplimentary
            ? "OpenWork Web is included for this organization at no charge. The Team plan and built-in AI model access remain separate purchases."
            : "OpenWork Web, team seats, and built-in AI model access are separate purchases. Your expected monthly total reflects the subscriptions shown below."
          : "The Team plan and built-in AI model access are separate purchases. Your expected monthly total reflects the subscriptions shown below."}
      >
      {stripeError && stripeBilling ? (
        <DenNotice message={stripeError} className="mb-6" />
      ) : null}

      {invitation ? (
        <DenNotice
          tone="neutral"
          className="mb-6"
          message="Your invitation is saved as a draft. Return to Members to review and send it."
          action={<DenButton variant="secondary" size="sm" onClick={goToMembers}>Return to invitation</DenButton>}
        />
      ) : null}

      {returnTo && planActiveLabel ? (
        <DenNotice
          tone="info"
          className="mb-6"
          message={planActiveLabel}
          action={<DenButton variant="secondary" size="sm" data-testid="billing-return-to-settings" onClick={() => router.push(returnTo)}>
            {checkoutReturnLabel({ returnTo, kind: "plan" })}
          </DenButton>}
        />
      ) : null}

      {awaitingPayment ? (
        <DenNotice
          tone="info"
          className="mb-6"
          message={unconfirmed
            ? "Your subscription hasn’t changed yet. If you paid, check again before starting another checkout."
            : "Finish or cancel in your browser, then check your billing details here."}
          action={<div className="flex flex-wrap gap-2">
            <DenButton variant="secondary" size="sm" loading={stripeBusy} onClick={() => void checkPayment()}>Check status</DenButton>
            {unconfirmed ? <DenButton variant="ghost" size="sm" disabled={stripeBusy} onClick={() => void checkPayment(true)}>I canceled checkout</DenButton> : null}
          </div>}
        />
      ) : null}

      {billingLockNotice ? (
        <DenNotice tone="neutral" className="mb-6" message={billingLockNotice} />
      ) : null}

      {checkoutOutcome === "complete" && planActiveLabel ? (
        <DenNotice tone="info" icon={Check} className="mb-6" message={planActiveLabel} />
      ) : checkoutOutcome === "canceled" ? (
        <DenNotice tone="neutral" className="mb-6" message="Checkout canceled. Nothing was charged." />
      ) : null}

      {stripeReturnChecking ? (
        <DenNotice
          tone="info"
          className="mb-6"
          message="We're checking your subscription. This page will refresh automatically."
        />
      ) : null}

      {!stripeBilling ? (
        <DenCard size="spacious">
          {stripeBusy ? (
            <div className="flex min-h-36 items-center justify-center gap-3 text-[14px] text-gray-500">
              <RefreshCw className="size-4 animate-spin text-[#635BFF]" aria-hidden="true" />
              Loading billing details...
            </div>
          ) : (
            <div className="mx-auto grid max-w-lg justify-items-start gap-3">
              <p className="text-[16px] font-medium text-gray-950">Billing details could not be loaded</p>
              <p className="text-[13px] leading-6 text-gray-500">{stripeError ?? "The billing response did not include the details this page needs."}</p>
              <DenButton icon={RefreshCw} onClick={() => void (awaitingPayment ? checkPayment() : refreshStripeBilling(false))}>Try again</DenButton>
            </div>
          )}
        </DenCard>
      ) : (
        <>
      {showPlanCard && planSummary && planOffers ? (
        <BillingPlanCard
          key={requestedAddPeople ?? "auto"}
          plan={planSummary}
          plans={planOffers}
          seatQuantity={seatsActive ? seatBilling?.subscription?.quantity ?? null : null}
          seatInterval={seatBilling?.interval ?? "month"}
          canManageBilling={canManageBillingSettings && !awaitingPayment}
          canOpenPortal={canOpenPortal && !awaitingPayment}
          requestedAddPeople={requestedAddPeople}
          requestedPlan={requestedPlan}
          busy={stripeActionBusy === "seat-checkout" ? null : stripeActionBusy}
          checkoutPlan={checkoutPlan}
          notSold={planNotSold}
          onStartPlan={(plan, addPeople) => void startPlanCheckout(plan, addPeople)}
          onSwitchPlan={openPlanSwitch}
          onOpenPortal={() => void openStripePortal()}
        />
      ) : null}

      {switchPlan ? (
        <BillingPlanSwitchDialog
          plan={switchPlan}
          onCancel={() => setSwitchPlan(null)}
          onConfirm={confirmPlanSwitch}
        />
      ) : null}

      <DenCard className="mb-6 !p-0" data-testid="billing-summary-card">
        <DenSectionHeader
          className="p-6 pb-4"
          title="Your subscriptions"
          description={webFeatureEnabled
            ? webComplimentary
              ? "OpenWork Web is included without a Stripe subscription or per-member charge."
              : webCountsInvitations
                ? "Each plan is billed separately. OpenWork Web is $50 per member or pending invitation each month."
                : "Each plan is billed separately. OpenWork Web is $50 per joined organization member each month."
            : "Each plan is billed separately."}
          action={
            <DenButton variant="secondary" size="sm" icon={RefreshCw} loading={stripeBusy} onClick={() => void (awaitingPayment ? checkPayment() : refreshStripeBilling(false))}>
              Refresh
            </DenButton>
          }
        />
        <div className="border-t border-gray-200">
          <DenLineItemRow
            className="mx-4 rounded-[18px]"
            leading={
              <DenMarkTile
                label={showPlanCard
                  ? seatsActive && seatBilling?.subscription ? `${seatBilling.subscription.quantity}x` : String(planSummary?.people ?? activeMemberCount)
                  : seatsConfigured ? `${activeMemberCount}/${freeSeatCount}` : String(activeMemberCount)}
                active={seatsActive && (showPlanCard || billableSeatCount > 0)}
              />
            }
            title={showPlanCard && planSummary ? `${planName(planSummary.tier)} plan` : seatsActive ? "Team plan" : "Free plan"}
            description={
              showPlanCard
                ? peopleSummary
                : !seatsConfigured
                ? `${peopleSummary} · no seat charge`
                : seatsActive
                  ? `${billableSeatCount} ${billableSeatCount === 1 ? "user" : "users"} × ${seatPrice}`
                  : `${activeMemberCount} of ${freeSeatCount} users on the Free plan · nothing to pay`
            }
            value={seatsActive ? seatChargeLabel ?? "" : formatMoneyMinor(0, seatBilling?.currency ?? "usd")}
            valueCaption={`per ${seatBilling?.interval ?? "month"}`}
            badge={
              showPlanCard && planSummary
                ? planSummary.tier === "free"
                  ? <DenBadge tone="neutral">Free</DenBadge>
                  : <DenBadge tone="success" icon={Check}>Active</DenBadge>
                : !seatsConfigured
                ? <NotSoldBadge short />
                : seatsActive
                  ? <DenBadge tone="success" icon={Check}>Active</DenBadge>
                  : <DenBadge tone="neutral">Included</DenBadge>
            }
          />
          {webFeatureEnabled ? (
            <DenLineItemRow
              className="mx-4 rounded-[18px]"
              leading={<DenMarkTile label={webBilling ? `${webBilling.quantity}x` : "—"} active={webEligible} />}
              title="OpenWork Web"
              description={
                !webBilling
                  ? "Billing details are unavailable · browser access remains locked"
                  : webComplimentary
                    ? `${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)} covered · complimentary access`
                  : !webConfigured
                    ? billingNotConfiguredMessage("web")
                    : webSubscribed
                      ? `${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)} × ${webPrice} · ${formatSubscriptionStatus(webStatus ?? "unknown")}`
                      : `${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)} · not subscribed`
              }
              value={webComplimentary ? formatMoneyMinor(0, webBilling?.currency ?? "usd") : webCountsTowardTotal ? webChargeLabel ?? "" : formatMoneyMinor(0, webBilling?.currency ?? "usd")}
              valueCaption={webComplimentary ? "no charge" : `per ${webBilling?.interval ?? "month"}`}
              badge={
                webComplimentary
                  ? <DenBadge tone="success" icon={Check}>Complimentary</DenBadge>
                  : !webBilling || !webConfigured
                  ? <NotSoldBadge short />
                  : webPaymentFailed
                    ? <DenBadge tone="warning">Payment failed</DenBadge>
                    : webCancelling
                      ? <DenBadge tone="warning">Cancelling</DenBadge>
                      : webEligible
                        ? <DenBadge tone="success" icon={Check}>Active</DenBadge>
                        : webSubscribed
                          ? <DenBadge tone="warning">Access locked</DenBadge>
                          : <DenBadge tone="neutral">Off</DenBadge>
              }
            />
          ) : null}
          <DenLineItemRow
            className="mx-4 rounded-[18px]"
            leading={<DenMarkTile label={`${activeMemberCount}x`} active={aiActive} />}
            title="AI model access"
            description={
              !aiConfigured
                ? `${billingNotConfiguredMessage("inference")} Your team uses its own providers.`
                : aiActive
                  ? `${activeMemberCount} ${activeMemberCount === 1 ? "user" : "users"} × ${stripePrice} · billed for every member and pending invitation`
                  : "Not subscribed · your team uses their own API keys"
            }
            value={aiActive ? aiChargeLabel ?? "" : formatMoneyMinor(0, stripeBilling.currency)}
            valueCaption={`per ${stripeBilling.interval}`}
            badge={
              !aiConfigured
                ? <NotSoldBadge short />
                : aiPaymentFailed
                  ? <DenBadge tone="warning">Payment failed</DenBadge>
                  : aiActive
                    ? <DenBadge tone="success" icon={Check}>Active</DenBadge>
                    : <DenBadge tone="neutral">Off</DenBadge>
            }
          />
          <DenLineItemRow
            className="mt-1 border-t border-gray-200"
            emphasis
            title="Expected monthly total"
            value={totalLabel ?? ""}
            valueCaption={`per ${stripeBilling.interval}`}
          />
          <div className="flex items-center gap-3 border-t border-gray-200 px-4 py-3" data-testid="billing-invoices-row">
            <div className="w-9 shrink-0" />
            <p className="min-w-0 flex-1 text-[14px] font-medium text-gray-950">Invoices</p>
            {canViewInvoices ? (
              <DenButton variant="secondary" size="sm" onClick={() => router.push(getBillingInvoicesRoute(activeOrg?.slug))}>
                View invoices
              </DenButton>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[13px] text-gray-500">
                <LockKeyhole className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
                {permissionLockReason("billing_invoices.view")}
              </span>
            )}
          </div>
        </div>
      </DenCard>

      {webFeatureEnabled ? (
        <DenCard className="mb-6" data-testid="billing-openwork-web-card">
          <DenSectionHeader
            title="OpenWork Web"
            description={webComplimentary
              ? "Browser access is included for every joined organization member at no charge."
              : webCountsInvitations
                ? "Browser access for your organization — $50 per member or pending invitation each month."
                : "Browser access for your organization — $50 per joined member each month."}
            action={
              webComplimentary
                ? <DenBadge tone="success" icon={Check}>Complimentary</DenBadge>
                : !webBilling || !webConfigured
                ? <NotSoldBadge />
                : webPaymentFailed
                  ? <DenBadge tone="warning">Payment failed</DenBadge>
                  : webCancelling
                    ? <DenBadge tone="warning">Cancelling</DenBadge>
                    : webEligible
                      ? <DenBadge tone="success" icon={Check}>Active</DenBadge>
                      : webSubscribed
                        ? <DenBadge tone="warning">Access locked</DenBadge>
                        : <DenBadge tone="neutral">Off</DenBadge>
            }
          />

          {!webBilling ? (
            <DenNotice
              className="mt-5"
              message="OpenWork Web billing details are unavailable. Browser access remains locked until the subscription can be confirmed."
            />
          ) : (
            <>
              <DenNotice
                className="mt-5"
                tone={webComplimentary ? "info" : !webConfigured ? "neutral" : webPaymentFailed ? "error" : webEligible ? "info" : "warning"}
                message={
                  webComplimentary
                    ? "OpenWork Web is included for this organization without a Stripe subscription or per-member charge."
                    : !webConfigured
                    ? billingNotConfiguredMessage("web")
                    : webPaymentFailed
                      ? webPaymentStatus === "payment_failed"
                        ? "The latest payment failed, so OpenWork Web is locked. Update the payment method to restore access."
                        : `The payment is ${formatSubscriptionStatus(webPaymentStatus ?? "failed").toLowerCase()}, so OpenWork Web is locked. Update the payment method to restore access.`
                      : webCancelling
                        ? `Cancellation is scheduled. Access continues through ${webRenewsOn ?? "the end of the current billing period"}; the subscription can be reactivated any time before then.`
                        : webEligible
                          ? "OpenWork Web is active for this organization."
                          : webSubscribed
                            ? `This subscription is ${formatSubscriptionStatus(webStatus ?? "unknown").toLowerCase()}, so OpenWork Web is locked.`
                            : "No OpenWork Web subscription is active. Purchase it from the OpenWork Web page."
                }
              />

              <p className="mt-5 text-[14px] leading-6 text-gray-600" data-testid="billing-openwork-web-quantity-definition">
                {webComplimentary
                  ? "Every joined organization member is covered, including the owner. Pending invitations are not counted until they join."
                  : getOpenWorkWebQuantityExplanation(webQuantityDefinition)}
              </p>
              <div className="mt-4 rounded-2xl border border-gray-200 bg-gray-50 p-4" data-testid="billing-openwork-web-price-breakdown">
                <p className="text-[22px] font-semibold tracking-[-0.03em] text-gray-950">
                  {webComplimentary
                    ? `${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)} covered`
                    : `${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)} × ${webPrice}`}
                </p>
                <p className="mt-1 text-[14px] text-gray-600">
                  {webComplimentary ? "$0.00 monthly charge" : `${webChargeLabel} per ${webBilling.interval}`}
                </p>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <BillingStat label="Plan" value="OpenWork Web" />
                <BillingStat label={webComplimentary ? "Access" : "Unit price"} value={webComplimentary ? "Complimentary" : `${webPrice ?? "—"} / member / month`} />
                <BillingStat label={webComplimentary ? "Members covered" : webCountsInvitations ? "Users billed" : "Members billed"} value={String(webBilling.quantity)} />
                <BillingStat label="Expected monthly total" value={webComplimentary ? "$0.00" : webChargeLabel ?? "—"} />
              </div>

              {!webComplimentary ? (
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3" data-testid="billing-openwork-web-lifecycle">
                  <BillingStat label="Subscription status" value={webStatus ? formatSubscriptionStatus(webStatus) : "Not subscribed"} />
                  <BillingStat label="Payment status" value={webPaymentStatus ? formatSubscriptionStatus(webPaymentStatus) : "Not available"} />
                  <BillingStat
                    label={webCancelling ? "Access ends" : "Next renewal"}
                    value={webRenewsOn ?? "Not available"}
                  />
                </div>
              ) : null}

              {!webComplimentary && !webQuantityCurrent ? (
                <DenNotice
                  className="mt-5"
                  tone="info"
                  message={`Your organization now has ${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)}; billing updates to match shortly.`}
                />
              ) : null}

              <DenActionList className="mt-5">
                <DenActionRow
                  description={webComplimentary
                    ? "Every joined member is covered without a per-member charge. Manage membership without changing this grant."
                    : webCountsInvitations
                      ? "Add or remove members and invitations to change what your organization is billed."
                      : "Add or remove members to change what your organization is billed. Pending invitations are never billed."}
                  action={<DenButton variant="secondary" onClick={goToMembers}>Manage members</DenButton>}
                />
                {webComplimentary || (!webConfigured && !webSubscribed) ? null : webSubscribed ? (
                  <DenActionRow
                    description={
                      webCancelling
                        ? "Open Stripe to reactivate before access ends, update payment details, or review invoices."
                        : "Open Stripe to update payment details, review invoices, change the subscription, or cancel it."
                    }
                    action={
                      <DenButton
                        variant={webPaymentFailed ? "primary" : "secondary"}
                        disabled={!canOpenPortal || awaitingPayment}
                        loading={stripeActionBusy === "portal"}
                        onClick={openStripePortal}
                      >
                        {webPaymentFailed ? "Update payment method" : "Manage or cancel"}
                      </DenButton>
                    }
                  />
                ) : (
                  <DenActionRow
                    description={`Purchase from the OpenWork Web page — ${getOpenWorkWebQuantityDescription(webBilling.quantity, webQuantityDefinition)} × ${webPrice} per ${webBilling.interval}.`}
                    action={<DenButton onClick={() => router.push(getWebRoute(activeOrg?.slug))}>View OpenWork Web</DenButton>}
                  />
                )}
              </DenActionList>
            </>
          )}
        </DenCard>
      ) : null}

      {showPlanCard ? null : (
      <DenCard className="mb-6" data-testid="billing-seats-card">
        <DenSectionHeader
          title={seatsActive ? "Team plan" : "Free plan"}
          description={
            seatsConfigured
              ? `The Free plan is limited to ${freeSeatCount} users. The Team plan is ${seatPrice} per user per ${seatInterval} with no user limit. Pending invitations count as users until they expire.`
              : "Everyone you invite can use this workspace."
          }
          action={
            !seatsConfigured
              ? <NotSoldBadge />
              : seatsActive
                ? <DenBadge tone="success" icon={Check}>Active</DenBadge>
                : <DenBadge tone="neutral">Included</DenBadge>
          }
        />

        <DenNotice
          tone="neutral"
          className="mt-5"
          message={
            seatsConfigured
              ? "Does not include AI model access. That is a separate subscription, below."
              : "Plan billing is not set up on this deployment, so there is no user limit and no per-user charge. AI model access is tracked separately, below."
          }
        />

        {seatsConfigured && seatsActive ? (
          <DenNotice
            tone="info"
            className="mt-5"
            message={`You are charged ${seatChargeLabel} per ${seatInterval}: ${billableSeatCount} ${billableSeatCount === 1 ? "user" : "users"} × ${seatPrice}. Each person you add or remove changes this.`}
          />
        ) : seatsConfigured ? (
          <DenUsageMeter
            className="mt-5"
            label="Free plan users"
            used={activeMemberCount}
            total={freeSeatCount}
            caption={
              freeSeatsLeft > 0
                ? `${freeSeatsLeft} more ${freeSeatsLeft === 1 ? "user fits" : "users fit"} on the Free plan.`
                : "The Free plan is full. Upgrade to the Team plan to invite more people."
            }
          />
        ) : null}

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <BillingStat label="Active users" value={String(activeMemberCount)} />
          <BillingStat label="Plan cost" value={seatsConfigured ? seatChargeLabel ?? "" : formatMoneyMinor(0, seatBilling?.currency ?? "usd")} />
        </div>

        <DenActionList className="mt-5">
          <DenActionRow
            description={
              seatsConfigured
                ? "Invite, remove, or change roles. Removing someone lowers your plan and AI bills."
                : "Invite, remove, or change roles. There is no member limit on this deployment."
            }
            action={<DenButton variant="secondary" onClick={goToMembers}>Manage members</DenButton>}
          />
          {!seatsConfigured ? null : seatsActive ? (
            <DenActionRow
              description={`Opens Stripe. Change your card, download invoices, or cancel the Team plan. Without it, the workspace is limited to ${freeSeatCount} users.`}
              action={
                <DenButton variant="secondary" disabled={!canOpenPortal || awaitingPayment} loading={stripeActionBusy === "portal"} onClick={openStripePortal}>
                  Manage subscription
                </DenButton>
              }
            />
          ) : (
            <DenActionRow
              description={`Unlocks Team features and more than ${freeSeatCount} users. ${seatPrice} per user per ${seatInterval}, for everyone in the workspace.`}
              action={
                <DenButton
                 
                  disabled={!canManageBillingSettings || awaitingPayment || seatBilling?.configured === false}
                  loading={stripeActionBusy === "seat-checkout"}
                  onClick={startSeatCheckout}
                >
                  Upgrade to Team
                </DenButton>
              }
            />
          )}
        </DenActionList>
      </DenCard>
      )}

      <DenCard data-testid="billing-ai-card">
        <DenSectionHeader
          title="AI model access"
          description="Use OpenWork's built-in models with no API keys to manage. Separate from seats."
          action={
            !aiConfigured
              ? <NotSoldBadge />
              : aiPaymentFailed
                ? <DenBadge tone="warning">Payment failed</DenBadge>
                : aiActive
                  ? <DenBadge tone="success" icon={Check}>Active</DenBadge>
                  : <DenBadge tone="neutral">Off</DenBadge>
          }
        />

        <DenNotice
          tone={!aiConfigured ? "neutral" : aiPaymentFailed ? "error" : "warning"}
          icon={!aiConfigured ? LockKeyhole : undefined}
          className="mt-5"
          action={!aiConfigured
            ? <DenButton variant="secondary" size="sm" href={getAiGatewayProvidersRoute(activeOrg?.slug)}>Add a team provider</DenButton>
            : undefined}
          message={
            !aiConfigured
              ? `${billingNotConfiguredMessage("inference")} Your team uses its own providers instead.`
              : aiPaymentFailed
                ? `Your last payment failed. Models stop working for everyone until it is settled. Seats and team access are not affected.${aiStatus ? ` Stripe reports this subscription as ${formatSubscriptionStatus(aiStatus).toLowerCase()}.` : ""}`
                : `Billed for every member and pending invitation${seatsConfigured ? `, including the free ${freeSeatCount} seats` : ""}. Inviting someone increases this bill by ${stripePrice} per ${stripeBilling.interval}.`
          }
        />

        {aiConfigured ? (
          <div className="mt-5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-[13px] text-gray-500">
              {activeMemberCount} {activeMemberCount === 1 ? "user" : "users"} × {stripePrice} =
            </span>
            <span className="text-[22px] font-semibold tracking-[-0.03em] text-gray-950">{aiChargeLabel}</span>
            <span className="text-[13px] text-gray-500">
              per {stripeBilling.interval}
              {aiActive && aiRenewsOn ? (aiCancelling ? ` · access ends ${aiRenewsOn}` : ` · renews ${aiRenewsOn}`) : ""}
            </span>
          </div>
        ) : null}

        {aiActive || aiConfigured ? (
        <DenActionList className="mt-5">
          {aiActive ? (
            <DenActionRow
              description={
                aiCancelling
                  ? `Cancellation is scheduled. Access continues until ${aiRenewsOn ?? "the end of the period"}, and you can resume from Stripe before then.`
                  : "Opens Stripe. Change your card, download invoices, or cancel. Access continues until the end of the period you already paid for."
              }
              action={
                <DenButton
                  variant={aiPaymentFailed ? "primary" : "secondary"}
                 
                  disabled={!canOpenPortal || awaitingPayment}
                  loading={stripeActionBusy === "portal"}
                  onClick={openStripePortal}
                >
                  {aiPaymentFailed ? "Update payment method" : "Manage subscription"}
                </DenButton>
              }
            />
          ) : aiConfigured ? (
            <DenActionRow
              description={`Turning this on costs ${aiChargeLabel} per ${stripeBilling.interval} for your ${activeMemberCount} ${activeMemberCount === 1 ? "member" : "members"}, not ${stripePrice}. You subscribe from the OpenWork Models page.`}
              action={
                <DenButton onClick={() => router.push(getInferenceRoute(activeOrg?.slug))}>
                  View OpenWork Models
                </DenButton>
              }
            />
          ) : null}
          {aiActive ? (
            <DenActionRow
              description="To lower this bill, remove members you are no longer working with. There is no way to buy model access for only some of your team."
              action={<DenButton variant="secondary" onClick={goToMembers}>Manage members</DenButton>}
            />
          ) : null}
        </DenActionList>
        ) : null}
      </DenCard>
        </>
      )}
      </DashboardPageTemplate>
    </div>
  );
}
