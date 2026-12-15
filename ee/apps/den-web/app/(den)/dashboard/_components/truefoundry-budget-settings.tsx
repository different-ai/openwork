"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { GatewayTrueFoundryStatus, TrueFoundryBudgetPresence } from "@openwork/types/den/gateway";
import type { BudgetAuthority } from "@openwork/types/den/inference";
import { useEffect, useId, useRef, useState } from "react";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenSwitch } from "../../_components/ui/switch";
import { TRACK_USAGE_COSTS_LABEL } from "./truefoundry-provider-data";

export function UsageCostsSetting({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="mt-3 flex items-start gap-3 border-t border-gray-100 pt-3">
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-gray-900" id="truefoundry-track-usage-costs-label">{TRACK_USAGE_COSTS_LABEL}</span>
      </span>
      <DenSwitch checked={checked} disabled={disabled} aria-label={TRACK_USAGE_COSTS_LABEL} testId="truefoundry-track-usage-costs" onChange={onChange} />
    </div>
  );
}

export function BudgetPresenceRow({ result, portalUrl }: { result: TrueFoundryBudgetPresence | null; portalUrl?: string | null }) {
  if (!result) return <div role="status" aria-label="Checking TrueFoundry budget rules"><DenSkeleton className="mt-2 h-4 w-48" /></div>;
  const check = portalUrl ? <a href={portalUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">Check budgets in TrueFoundry</a> : "Check budgets in TrueFoundry";
  let summary: string;
  if (result.status === "unavailable") {
    const reason = { denied: "access denied", timeout: "check timed out", key_missing: "admin key missing", invalid_response: "response not recognized", request_failed: "check failed" }[result.reason];
    summary = result.reason === "key_missing" ? "Replace the admin key to check TrueFoundry budgets." : `TrueFoundry budgets not verified (${reason}).`;
  } else {
    const counts = [result.enforce ? `${result.enforce} enforcing` : "", result.soft_enforce ? `${result.soft_enforce} conditionally enforcing` : "", result.audit ? `${result.audit} monitoring only` : ""].filter(Boolean);
    const counted = counts.length ? `Rules found: ${counts.join(", ")}. ` : "";
    if (result.status === "partial") {
      const unverified = result.unverified ? ` ${result.unverified} ${result.unverified === 1 ? "rule not verified" : "rules not verified"}.` : "";
      summary = `${counted}${result.completeList ? "Not all rules were verified." : "The rule list is incomplete."}${unverified} A spending cap is not confirmed.`;
    } else if (!result.enforce && !result.soft_enforce) {
      summary = `${counted}No active rule enforces a budget. Switching off OpenWork limits will leave this connection without a spending cap.`;
    } else {
      summary = `${counted}The check does not confirm which requests are covered.`;
    }
  }
  return <p role="status" className="mt-2 border-t border-gray-100 pt-2 text-[13px] text-gray-600">{summary} {check}.</p>;
}

export function TrueFoundryBudgetSettings({ status, disabled, onTrackCosts, onSetAuthority, checkBudgets }: {
  status: Pick<GatewayTrueFoundryStatus, "budgetAuthority" | "trackUsageCosts" | "activeOpenWorkLimits"> & Pick<Partial<GatewayTrueFoundryStatus>, "controlPlaneUrl">;
  disabled: boolean;
  onTrackCosts: (checked: boolean, acknowledged: boolean) => void;
  onSetAuthority: (authority: BudgetAuthority) => void;
  checkBudgets: (signal: AbortSignal) => Promise<TrueFoundryBudgetPresence>;
}) {
  const [confirmation, setConfirmation] = useState<BudgetAuthority | "disable-tracking" | null>(null);
  const cancelBudgetRef = useRef<HTMLButtonElement | null>(null);
  const authorityName = useId();
  const [presence, setPresence] = useState<TrueFoundryBudgetPresence | null>(null);
  useEffect(() => {
    if (confirmation !== "provider") return;
    const request = new AbortController();
    void checkBudgets(request.signal).then((result) => {
      if (!request.signal.aborted) setPresence(result);
    }, () => {
      if (!request.signal.aborted) setPresence({ status: "unavailable", reason: "request_failed" });
    });
    return () => request.abort();
  }, [confirmation, checkBudgets]);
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
            <input type="radio" name={authorityName} checked={status.budgetAuthority === "provider"} onChange={() => { setPresence(null); setConfirmation("provider"); }} />
            Provider budgets (TrueFoundry)
          </label>
        </div>
      </fieldset>
      {status.budgetAuthority === "provider"
        ? <p className="text-[12px] text-gray-500">Excluded from OpenWork limits.</p>
        : !status.trackUsageCosts ? <p className="text-[12px] text-gray-500">OpenWork limits require cost tracking to be turned on.</p> : null}
    </fieldset>
    <AlertDialog.Root open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
        <AlertDialog.Popup initialFocus={cancelBudgetRef} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--dls-text-secondary)]">
          <AlertDialog.Title className="text-[15px] font-medium text-gray-950">{confirmation === "openwork" ? "Use OpenWork limits?" : confirmation === "disable-tracking" ? "Turn off cost tracking?" : "Use TrueFoundry budgets?"}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-gray-600">
            {confirmation === "openwork" ? (status.trackUsageCosts ? "OpenWork spending limits can block requests on this connection again." : "OpenWork spending limits will apply when cost tracking is turned on.")
              : confirmation === "disable-tracking" ? "OpenWork stops recording costs and applying its limits to this connection."
              : "OpenWork limits stop applying to this connection. This does not set a TrueFoundry budget."}
            {confirmation !== "openwork" && (status.activeOpenWorkLimits.provider || status.activeOpenWorkLimits.organization)
              ? ` Limits that stop applying: ${[status.activeOpenWorkLimits.provider && "TrueFoundry limit", status.activeOpenWorkLimits.organization && "default limit"].filter(Boolean).join(", ")}.` : null}
          </AlertDialog.Description>
          {confirmation === "provider" ? <BudgetPresenceRow result={presence} portalUrl={status.controlPlaneUrl} /> : null}
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialog.Close ref={cancelBudgetRef} className={buttonVariants({ variant: "secondary" })}>Cancel</AlertDialog.Close>
            <DenButton disabled={confirmation === "provider" && !presence} onClick={() => {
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
