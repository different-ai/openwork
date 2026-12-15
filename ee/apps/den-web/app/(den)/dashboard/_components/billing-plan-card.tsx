"use client";

import { useState } from "react";
import { Check, LockKeyhole } from "lucide-react";
import { DenBadge } from "../../_components/ui/badge";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenCard } from "../../_components/ui/card";
import { DenInput } from "../../_components/ui/input";
import { DenLineItemRow, DenMarkTile } from "../../_components/ui/line-item-row";
import { DenNotice } from "../../_components/ui/notice";
import { DenSectionHeader } from "../../_components/ui/section-header";
import { formatMoneyMinor } from "../../_lib/den-flow";
import {
  billingNotConfiguredMessage,
  defaultTeamPeople,
  isPlanCheckoutTier,
  peopleLabel,
  PLAN_MAX_ADD_PEOPLE,
  quotePlan,
  type BillingPlans,
  type BillingPlanSummary,
  type PlanCheckoutTier,
} from "../../_lib/billing-checkout";
import { planName, planUsageLabel } from "../../_lib/plan-display";
import { ENTERPRISE_CONTACT_URL } from "../_lib/enterprise-contact";

export type BillingPlanCardBusy = "plan-checkout" | "plan-switch" | "portal" | null;

function PlanOffer({
  plan,
  people,
  plans,
  primary,
  canManageBilling,
  busy,
  onStart,
}: {
  plan: PlanCheckoutTier;
  people: number;
  plans: BillingPlans;
  primary: boolean;
  canManageBilling: boolean;
  busy: boolean;
  onStart: () => void;
}) {
  const offer = plans[plan];
  const quote = quotePlan({ plan, people });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid={`billing-plan-offer-${plan}`}>
      <div className="grid gap-1">
        <p className="text-[14px] font-medium text-gray-950">{planName(plan)}</p>
        <p className="text-[13px] text-gray-500" data-testid={`billing-plan-quote-${plan}`}>
          {quote.people} {quote.people === 1 ? "person" : "people"} × {formatMoneyMinor(quote.unitAmount, offer.currency)} = {formatMoneyMinor(quote.monthlyTotal, offer.currency)} per {offer.interval}
        </p>
      </div>
      <DenButton
        size="sm"
        variant={primary ? "primary" : "secondary"}
        disabled={!canManageBilling}
        loading={busy}
        onClick={onStart}
        data-testid={`billing-plan-start-${plan}`}
      >
        Start {planName(plan)}
      </DenButton>
    </div>
  );
}

function ContractOffer() {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="billing-plan-offer-contract">
      <div className="grid gap-1">
        <p className="text-[14px] font-medium text-gray-950">{planName("enterprise")}</p>
        <p className="text-[13px] text-gray-500">Custom contract and invoicing.</p>
      </div>
      <a href={ENTERPRISE_CONTACT_URL} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "secondary", size: "compact" })}>
        Talk to us
      </a>
    </div>
  );
}

export function BillingPlanCard({
  plan,
  plans,
  seatQuantity,
  seatInterval,
  canManageBilling,
  canOpenPortal,
  requestedAddPeople,
  requestedPlan,
  busy,
  checkoutPlan,
  notSold,
  onStartPlan,
  onSwitchPlan,
  onOpenPortal,
}: {
  plan: BillingPlanSummary;
  plans: BillingPlans;
  seatQuantity: number | null;
  seatInterval: string;
  canManageBilling: boolean;
  canOpenPortal: boolean;
  requestedAddPeople: number | null;
  requestedPlan: PlanCheckoutTier | null;
  busy: BillingPlanCardBusy;
  checkoutPlan: PlanCheckoutTier | null;
  notSold: PlanCheckoutTier[];
  onStartPlan: (plan: PlanCheckoutTier, addPeople: number) => void;
  onSwitchPlan: (plan: PlanCheckoutTier) => void;
  onOpenPortal: () => void;
}) {
  const [wantedPeople, setWantedPeople] = useState(() => defaultTeamPeople(plan, requestedAddPeople));
  const minimum = Math.max(1, plan.people);
  const people = Math.min(plan.people + PLAN_MAX_ADD_PEOPLE, Math.max(minimum, wantedPeople));
  const sold = (tier: PlanCheckoutTier) => plans[tier].available && !notSold.includes(tier);
  const teamSold = sold("team");
  const enterpriseSold = sold("enterprise");
  const paidByStripe = !plan.contracted && plan.source === "stripe" && isPlanCheckoutTier(plan.tier);
  const currentTier = isPlanCheckoutTier(plan.tier) ? plan.tier : null;
  const currentOffer = plans[currentTier ?? "team"];
  const billedPeople = seatQuantity ?? plan.people;
  const adminSetUsage = planUsageLabel(plan);
  const switchTarget: PlanCheckoutTier | null = paidByStripe && billedPeople > 0
    ? currentTier === "team" && enterpriseSold ? "enterprise" : currentTier === "enterprise" && teamSold ? "team" : null
    : null;
  const enterprisePrimary = requestedPlan === "enterprise";

  return (
    <DenCard className="mb-6" data-testid="billing-plan-card">
      <DenSectionHeader
        title="Plan"
        description={adminSetUsage ?? peopleLabel(plan)}
        action={
          plan.tier === "free"
            ? <DenBadge tone="neutral">Free</DenBadge>
            : <DenBadge tone="success" icon={Check}>{planName(plan.tier)}</DenBadge>
        }
      />

      <div className="mt-4 border-t border-gray-200">
        {plan.contracted ? (
          <DenLineItemRow title="Enterprise agreement" description={plan.tier === "free" ? "Enterprise access paused. Contact your billing admin." : "Billed under your contract"} value="See invoices" />
        ) : plan.tier !== "free" ? (
          <DenLineItemRow
            leading={<DenMarkTile label={`${billedPeople}x`} active />}
            title={planName(plan.tier)}
            description={paidByStripe
              ? `${billedPeople} ${billedPeople === 1 ? "person" : "people"} × ${formatMoneyMinor(currentOffer.unitAmount, currentOffer.currency)}`
              : "Included for this workspace"}
            value={paidByStripe ? formatMoneyMinor(billedPeople * currentOffer.unitAmount, currentOffer.currency) : formatMoneyMinor(0, currentOffer.currency)}
            valueCaption={`per ${seatInterval}`}
          />
        ) : teamSold || enterpriseSold ? (
          <div data-testid="billing-plan-offers">
            <label className="flex items-center justify-between gap-3 pt-4 text-[13px] text-gray-500">
              People on the plan
              <DenInput
                type="number"
                className="!h-8 w-24 !px-3"
                min={minimum}
                max={plan.people + PLAN_MAX_ADD_PEOPLE}
                value={people}
                disabled={!canManageBilling}
                onChange={(event) => {
                  const next = Number.parseInt(event.target.value, 10);
                  if (Number.isFinite(next)) setWantedPeople(next);
                }}
              />
            </label>
            <div className="divide-y divide-gray-100">
              {teamSold ? (
                <PlanOffer
                  plan="team"
                  people={people}
                  plans={plans}
                  primary={!enterprisePrimary}
                  canManageBilling={canManageBilling}
                  busy={busy === "plan-checkout" && checkoutPlan === "team"}
                  onStart={() => onStartPlan("team", people - plan.people)}
                />
              ) : null}
              {enterpriseSold ? (
                <PlanOffer
                  plan="enterprise"
                  people={people}
                  plans={plans}
                  primary={enterprisePrimary || !teamSold}
                  canManageBilling={canManageBilling}
                  busy={busy === "plan-checkout" && checkoutPlan === "enterprise"}
                  onStart={() => onStartPlan("enterprise", people - plan.people)}
                />
              ) : <ContractOffer />}
            </div>
          </div>
        ) : (
          <DenNotice
            className="mt-4"
            tone="neutral"
            icon={LockKeyhole}
            message={billingNotConfiguredMessage("team")}
          />
        )}
      </div>

      {switchTarget ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-4" data-testid="billing-plan-switch">
          <p className="text-[13px] text-gray-500">
            {planName(switchTarget)} is {formatMoneyMinor(plans[switchTarget].unitAmount, plans[switchTarget].currency)} per person per {plans[switchTarget].interval}: {formatMoneyMinor(billedPeople * plans[switchTarget].unitAmount, plans[switchTarget].currency)} for {billedPeople} {billedPeople === 1 ? "person" : "people"}.
          </p>
          <DenButton
            size="sm"
            variant={switchTarget === "enterprise" ? "primary" : "secondary"}
            disabled={!canManageBilling}
            loading={busy === "plan-switch"}
            onClick={() => onSwitchPlan(switchTarget)}
            data-testid={`billing-plan-switch-${switchTarget}`}
          >
            Switch to {planName(switchTarget)}
          </DenButton>
        </div>
      ) : null}

      {paidByStripe ? (
        <div className="mt-4 flex justify-end">
          <DenButton variant="secondary" size="sm" disabled={!canOpenPortal} loading={busy === "portal"} onClick={onOpenPortal}>
            Manage plan
          </DenButton>
        </div>
      ) : null}
    </DenCard>
  );
}
