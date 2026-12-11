"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { GatewayTrueFoundryStatus } from "@openwork/types/den/gateway";
import type { BudgetAuthority } from "@openwork/types/den/inference";
import { useId, useRef, useState } from "react";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { DenSwitch } from "../../_components/ui/switch";
import { TRACK_USAGE_COSTS_DESCRIPTION, TRACK_USAGE_COSTS_LABEL } from "./truefoundry-provider-data";

export function UsageCostsSetting({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="mt-3 flex items-start gap-3 border-t border-gray-100 pt-3">
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-gray-900" id="truefoundry-track-usage-costs-label">{TRACK_USAGE_COSTS_LABEL}</span>
        <span className="mt-0.5 block text-[12px] leading-5 text-gray-500">{TRACK_USAGE_COSTS_DESCRIPTION}</span>
      </span>
      <DenSwitch checked={checked} disabled={disabled} aria-label={TRACK_USAGE_COSTS_LABEL} testId="truefoundry-track-usage-costs" onChange={onChange} />
    </div>
  );
}

export function TrueFoundryBudgetSettings({ status, disabled, onTrackCosts, onSetAuthority }: {
  status: Pick<GatewayTrueFoundryStatus, "budgetAuthority" | "trackUsageCosts" | "activeOpenWorkLimits">;
  disabled: boolean;
  onTrackCosts: (checked: boolean, acknowledged: boolean) => void;
  onSetAuthority: (authority: BudgetAuthority) => void;
}) {
  const [confirmation, setConfirmation] = useState<BudgetAuthority | "disable-tracking" | null>(null);
  const cancelBudgetRef = useRef<HTMLButtonElement | null>(null);
  const authorityName = useId();
  return <>
    <fieldset className="mt-5 border-t border-gray-100 pt-3" disabled={disabled}>
      <legend className="text-[13px] font-medium text-gray-900">Cost tracking &amp; budget enforcement</legend>
      <UsageCostsSetting checked={status.trackUsageCosts} disabled={disabled} onChange={(checked) => {
        if (!checked && status.budgetAuthority === "openwork" && (status.activeOpenWorkLimits.provider || status.activeOpenWorkLimits.organization)) setConfirmation("disable-tracking");
        else onTrackCosts(checked, false);
      }} />
      <fieldset className="mt-2 pb-3" disabled={disabled}>
        <legend className="text-[13px] font-medium text-gray-900">Budget enforcement</legend>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-gray-700">
          <label className="inline-flex items-center gap-2">
            <input type="radio" name={authorityName} checked={status.budgetAuthority === "openwork"} onChange={() => setConfirmation("openwork")} />
            OpenWork limits
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="radio" name={authorityName} checked={status.budgetAuthority === "provider"} onChange={() => setConfirmation("provider")} />
            Provider budgets (TrueFoundry)
          </label>
        </div>
      </fieldset>
      {status.budgetAuthority === "provider"
        ? <DenNotice tone="info" message="TrueFoundry manages hard budget enforcement for this connection. OpenWork spending limits do not block these requests." />
        : !status.trackUsageCosts ? <p className="text-[12px] text-gray-500">OpenWork limits require cost tracking to be turned on.</p> : null}
    </fieldset>
    <AlertDialog.Root open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
        <AlertDialog.Popup initialFocus={cancelBudgetRef} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none">
          <AlertDialog.Title className="text-[15px] font-medium text-gray-950">{confirmation === "openwork" ? "Use OpenWork limits?" : confirmation === "disable-tracking" ? "Turn off cost tracking?" : "Use TrueFoundry budgets?"}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-gray-600">
            {confirmation === "openwork" ? (status.trackUsageCosts ? "OpenWork spending limits can block requests on this connection again." : "OpenWork spending limits will apply when cost tracking is turned on.")
              : confirmation === "disable-tracking" ? "OpenWork will no longer record request costs or enforce provider and organization spending limits on this connection."
              : <>OpenWork provider and organization spending limits will no longer block requests on this connection. {status.activeOpenWorkLimits.provider || status.activeOpenWorkLimits.organization
              ? `Configured hard limits: ${[status.activeOpenWorkLimits.provider && "provider", status.activeOpenWorkLimits.organization && "organization"].filter(Boolean).join(" and ")}. ` : ""}
            {status.trackUsageCosts ? "OpenWork will continue recording known request costs. " : "OpenWork cost tracking will stay off. "}
            This change does not set up or verify a budget in TrueFoundry.</>}
          </AlertDialog.Description>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialog.Close ref={cancelBudgetRef} className={buttonVariants({ variant: "secondary" })}>Cancel</AlertDialog.Close>
            <DenButton onClick={() => {
              setConfirmation(null);
              if (confirmation === "disable-tracking") onTrackCosts(false, true);
              else if (confirmation) onSetAuthority(confirmation);
            }}>{confirmation === "openwork" ? "Use OpenWork limits" : confirmation === "disable-tracking" ? "Turn off cost tracking" : "Use TrueFoundry budgets"}</DenButton>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  </>;
}
