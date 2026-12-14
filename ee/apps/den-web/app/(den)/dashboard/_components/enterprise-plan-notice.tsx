"use client";

import { Lock } from "lucide-react";
import { buttonVariants } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { ENTERPRISE_CONTACT_URL } from "../_lib/enterprise-contact";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { planName } from "../../_lib/plan-display";

type Props = {
  feature: string;
  detail?: string;
  plan?: "team" | "enterprise";
  billingHref?: string;
};

export function EnterprisePlanNotice(props: Props) {
  const { orgContext } = useOrgDashboard();
  const teamPlan = props.plan === "team";
  const planLabel = planName(teamPlan ? "team" : "enterprise");
  const guidance = orgContext?.currentMember.isOwner
    ? "You can change the plan."
    : "Your workspace owner can change the plan.";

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
          <a href={props.billingHref ?? "/dashboard"} className={buttonVariants({ variant: "primary", size: "compact" })}>
            Upgrade to Team
          </a>
        ) : (
          <a
            href={ENTERPRISE_CONTACT_URL}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "primary", size: "compact" })}
          >
            Talk to us for Enterprise pricing
          </a>
        )}
      />
    </div>
  );
}
