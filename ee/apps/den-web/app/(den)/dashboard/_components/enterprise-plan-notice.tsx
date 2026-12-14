"use client";

import { usePathname } from "next/navigation";
import { Lock } from "lucide-react";
import { planUnitAmount, PLAN_CURRENCY, PLAN_INTERVAL } from "@openwork/types/den/billing-plans";
import { buttonVariants } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { ENTERPRISE_CONTACT_URL } from "../_lib/enterprise-contact";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { planName } from "../../_lib/plan-display";
import { formatMoneyMinor } from "../../_lib/den-flow";
import { getBillingRoute, getOrgAccessFlags } from "../../_lib/den-org";
import { upgradeHref } from "../../_lib/billing-checkout";

type Props = {
  feature: string;
  detail?: string;
  plan?: "team" | "enterprise";
  billingHref?: string;
};

export function enterpriseUpgradeLabel(): string {
  return `Upgrade to Enterprise · ${formatMoneyMinor(planUnitAmount("enterprise"), PLAN_CURRENCY)} per person per ${PLAN_INTERVAL}`;
}

export function EnterprisePlanNotice(props: Props) {
  const { orgContext } = useOrgDashboard();
  const pathname = usePathname();
  const teamPlan = props.plan === "team";
  const planLabel = planName(teamPlan ? "team" : "enterprise");
  const canManageBilling = orgContext
    ? getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions).canManageBilling
    : false;
  const enterpriseByCard = !teamPlan && orgContext?.capabilities.enterpriseByCard === true && canManageBilling;
  const billingHref = props.billingHref ?? getBillingRoute(orgContext?.organization.slug);
  const guidance = canManageBilling || orgContext?.currentMember.isOwner
    ? "You can change the plan."
    : "Your workspace owner can change the plan.";

  const contactLink = (variant: "primary" | "secondary") => (
    <a
      href={ENTERPRISE_CONTACT_URL}
      target="_blank"
      rel="noreferrer"
      className={buttonVariants({ variant, size: "compact" })}
      data-testid="enterprise-plan-notice-contact"
    >
      {variant === "primary" ? "Talk to us for Enterprise pricing" : "Talk to us"}
    </a>
  );

  return (
    <div className="mb-6" data-testid="enterprise-plan-notice">
      <DenNotice
        tone="neutral"
        presentation="inline"
        icon={Lock}
        className="flex-wrap px-0 [&>svg]:mt-0 [&>svg]:stroke-[1.5] [&>svg]:text-[var(--dls-text-secondary)] [&>span:first-of-type]:basis-64"
        message={
          <span className="text-[var(--dls-text-secondary)]">
            <span className="font-medium text-[var(--dls-text-primary)]" data-testid="enterprise-plan-notice-state">
              {props.feature} is part of the {planLabel} plan.
            </span>{" "}
            <span data-testid="enterprise-plan-notice-detail">
              {props.detail ?? "Your current configuration keeps working."}
            </span>{" "}
            <span data-testid="enterprise-plan-notice-guidance">{guidance}</span>
          </span>
        }
        action={teamPlan ? (
          <a href={billingHref} className={buttonVariants({ variant: "primary", size: "compact" })}>
            Upgrade to Team
          </a>
        ) : enterpriseByCard ? (
          <span className="flex flex-wrap gap-2">
            <a
              href={upgradeHref({ billingHref, plan: "enterprise", returnTo: pathname })}
              className={buttonVariants({ variant: "primary", size: "compact" })}
              data-testid="enterprise-plan-notice-upgrade"
            >
              {enterpriseUpgradeLabel()}
            </a>
            {contactLink("secondary")}
          </span>
        ) : contactLink("primary")}
      />
    </div>
  );
}
