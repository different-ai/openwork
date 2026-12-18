"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { GatewayTrueFoundryOpenWorkLimits, GatewayTrueFoundryStatus, TrueFoundryBudgetPresence } from "@openwork/types/den/gateway";
import type { BudgetAuthority } from "@openwork/types/den/inference";
import { useEffect, useId, useRef, useState } from "react";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenSwitch } from "../../_components/ui/switch";
import { TRACK_USAGE_COSTS_LABEL, trueFoundryPickedModels } from "./truefoundry-provider-data";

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

function isUncapped(result: TrueFoundryBudgetPresence | null) {
  return result?.status === "checked" && !result.enforce && !result.soft_enforce;
}

export function BudgetPresenceRow({ result, portalUrl }: { result: TrueFoundryBudgetPresence | null; portalUrl?: string | null }) {
  if (!result) return <div role="status" aria-label="Checking TrueFoundry budget rules" className="mt-3 border-t border-gray-100 pt-3"><DenSkeleton className="h-4 w-48" /></div>;
  let lead: string;
  let summary: string;
  let link = "Check budgets in TrueFoundry";
  if (result.status === "unavailable") {
    lead = "Could not check TrueFoundry budgets.";
    summary = { denied: "TrueFoundry denied access.", timeout: "The check timed out.", key_missing: "Replace the admin key to verify budgets.", invalid_response: "TrueFoundry returned an unrecognized response.", request_failed: "TrueFoundry did not return budget rules." }[result.reason];
  } else if (result.status === "partial") {
    lead = "Spending cap not confirmed in TrueFoundry.";
    const unverified = result.unverified ? `${result.unverified} ${result.unverified === 1 ? "rule not verified" : "rules not verified"}.` : "";
    summary = [result.completeList ? "" : "The rule list is incomplete.", unverified].filter(Boolean).join(" ");
  } else if (isUncapped(result)) {
    lead = "No spending cap found in TrueFoundry.";
    summary = "OpenWork does not create TrueFoundry budgets, so requests here will be uncapped until you add a rule.";
    link = "Open TrueFoundry budgets";
  } else {
    lead = "Found in TrueFoundry:";
    const counts = [result.enforce ? `${result.enforce} enforcing` : "", result.soft_enforce ? `${result.soft_enforce} conditionally enforcing` : "", result.audit ? `${result.audit} monitoring only` : ""].filter(Boolean).join(", ");
    summary = `${counts}. OpenWork cannot verify which users or models these rules cover.`;
    link = "Review budgets in TrueFoundry";
  }
  return <div role="status" className="mt-3 border-t border-gray-100 pt-3 text-[13px] leading-5 text-gray-600">
    <p><strong className="font-semibold text-gray-950">{lead}</strong>{summary ? ` ${summary}` : null}</p>
    {portalUrl ? <a href={portalUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block underline underline-offset-2">{link}</a> : null}
  </div>;
}

function OpenWorkLimitImpact({ limits, disableTracking }: { limits: GatewayTrueFoundryOpenWorkLimits; disableTracking: boolean }) {
  const policies = limits.policies?.slice(0, 3) ?? [];
  const extra = Math.max(0, (limits.totalCount ?? limits.policies?.length ?? 0) - policies.length);
  const lead = disableTracking ? "OpenWork will stop recording costs for TrueFoundry. " : "";
  if (policies.length) return <>
    <p>{lead}These OpenWork limits will stop covering TrueFoundry:</p>
    <ul className="mt-1.5 divide-y divide-gray-100">
      {policies.map(({ name, scope }, index) => <li key={`${scope}:${index}`} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1">
        <strong className="min-w-0 break-words font-medium text-gray-950">{name}</strong>
        <span>{scope === "provider" ? "becomes inactive" : "still applies to other providers"}</span>
      </li>)}
    </ul>
    {extra > 0 ? <p className="mt-1">and {extra} more</p> : null}
  </>;
  if (limits.provider || limits.organization) return <>
    {disableTracking ? <p>{lead.trim()}</p> : null}
    {limits.provider ? <p>Limits set for TrueFoundry will become inactive.</p> : null}
    {limits.organization ? <p>All-provider OpenWork limits will no longer cover TrueFoundry (they still apply to other providers).</p> : null}
  </>;
  return <p>{lead}OpenWork will stop enforcing spending limits on this connection.</p>;
}

export function TrueFoundryBudgetSettings({ status, disabled, onTrackCosts, onSetAuthority, checkBudgets }: {
  status: Pick<GatewayTrueFoundryStatus, "budgetAuthority" | "trackUsageCosts" | "activeOpenWorkLimits" | "availableModels" | "selectedModelIds" | "pricingCoverage" | "discoveryWarning"> & Pick<Partial<GatewayTrueFoundryStatus>, "controlPlaneUrl">;
  disabled: boolean;
  onTrackCosts: (checked: boolean, acknowledged: boolean) => void;
  onSetAuthority: (authority: BudgetAuthority) => void;
  checkBudgets: (signal: AbortSignal) => Promise<TrueFoundryBudgetPresence>;
}) {
  const [confirmation, setConfirmation] = useState<BudgetAuthority | "disable-tracking" | null>(null);
  const cancelBudgetRef = useRef<HTMLButtonElement | null>(null);
  const authorityName = useId();
  const [presence, setPresence] = useState<TrueFoundryBudgetPresence | null>(null);
  const selected = new Set(trueFoundryPickedModels(status));
  const coverage = status.pricingCoverage?.filter(({ modelId }) => selected.has(modelId));
  const priced = coverage?.filter((entry) => entry.status === "priced").length ?? 0;
  const unpriced = (coverage?.length ?? 0) - priced;
  const showCoverage = unpriced > 0 || (status.discoveryWarning && priced > 0 && priced === selected.size);
  const hasOpenWorkShortfall = unpriced > 0 && status.budgetAuthority === "openwork";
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
      {showCoverage || status.discoveryWarning ? <div role="status" className="space-y-1 text-[12px] leading-5 text-gray-600">
        {showCoverage ? <p className="text-[13px]">
          <strong className="font-medium text-gray-900">{priced} of {selected.size} {selected.size === 1 ? "selected model has" : "selected models have"} an upfront price.</strong>
          {hasOpenWorkShortfall ? " Models without an upfront price cannot run under hard OpenWork limits." : null}
        </p> : null}
        {status.discoveryWarning ? <p>{status.discoveryWarning}{hasOpenWorkShortfall ? " Or select Provider budgets (TrueFoundry) above." : null}</p> : null}
      </div> : null}
    </fieldset>
    <AlertDialog.Root open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
        <AlertDialog.Popup initialFocus={cancelBudgetRef} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--dls-text-secondary)]">
          <AlertDialog.Title className="text-[15px] font-medium text-gray-950">{confirmation === "openwork" ? "Use OpenWork limits?" : confirmation === "disable-tracking" ? "Turn off cost tracking?" : "Use TrueFoundry budgets?"}</AlertDialog.Title>
          <AlertDialog.Description render={<div />} className="mt-2 text-[13px] leading-5 text-gray-600">
            {confirmation === "openwork" ? (status.trackUsageCosts ? "OpenWork spending limits can block requests on this connection again." : "OpenWork spending limits will apply when cost tracking is turned on.")
              : <OpenWorkLimitImpact limits={status.activeOpenWorkLimits} disableTracking={confirmation === "disable-tracking"} />}
          </AlertDialog.Description>
          {confirmation === "provider" ? <BudgetPresenceRow result={presence} portalUrl={status.controlPlaneUrl} /> : null}
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialog.Close ref={cancelBudgetRef} className={buttonVariants({ variant: "secondary" })}>Cancel</AlertDialog.Close>
            <DenButton disabled={confirmation === "provider" && !presence} onClick={() => {
              setConfirmation(null);
              if (confirmation === "disable-tracking") onTrackCosts(false, true);
              else if (confirmation) onSetAuthority(confirmation);
            }}>{confirmation === "openwork" ? "Use OpenWork limits" : confirmation === "disable-tracking" ? "Turn off cost tracking" : isUncapped(presence) ? "Switch without a cap" : "Use TrueFoundry budgets"}</DenButton>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  </>;
}
