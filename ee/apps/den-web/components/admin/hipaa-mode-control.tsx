"use client";

import { useState } from "react";
import { DenButton } from "../../app/(den)/_components/ui/button";
import { sendAdmin } from "./admin-request";

type Policy = { hipaaEligible: boolean; hipaaMode: boolean; restrictedDeployment: boolean };

export function HipaaModeControl({ organizationId, policy, reload }: {
  organizationId: string; policy: Policy; reload: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!policy.hipaaEligible) {
    return policy.hipaaMode ? <p role="status" className="mb-5 text-sm">HIPAA restrictions remain on. Changes require an Enterprise plan.</p> : null;
  }
  const action = policy.hipaaMode ? "Disable HIPAA mode" : "Enable HIPAA mode";
  async function save() {
    if (busy || !policy.restrictedDeployment) return;
    setBusy(true);
    setError("");
    try {
      const result = await sendAdmin(`/v1/admin/organizations/${encodeURIComponent(organizationId)}/hipaa`, "PATCH", {
        expected: policy.hipaaMode, hipaaMode: !policy.hipaaMode,
      });
      if (!result.ok) setError(result.message);
      else reload();
    } catch {
      setError("Could not verify the change. Refresh before retrying.");
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  return <section className="mb-5 border-b border-gray-200 pb-5" aria-label="HIPAA mode">
    <h2 className="text-sm font-semibold text-gray-900">HIPAA mode · {policy.hipaaMode ? "On" : "Off"}</h2>
    <p className="mt-1 max-w-2xl text-sm text-gray-600">Restricts cloud processing, Workbot, automations and OpenWork models. This does not sign a BAA or certify compliance.</p>
    {!policy.restrictedDeployment && <p className="mt-2 text-sm">Changes require this organization’s dedicated deployment.</p>}
    {confirm && <p className="mt-2 text-sm">{policy.hipaaMode ? "Stop all protected traffic first. Standard services may resume after this change." : "Verify the isolated endpoint, agreements and telemetry-free builds first. Stop existing cloud jobs before switching."}</p>}
    <div className="mt-3 flex gap-2">
      <DenButton type="button" size="sm" variant="secondary" disabled={busy || !policy.restrictedDeployment} onClick={() => confirm ? void save() : setConfirm(true)}>{busy ? "Saving…" : confirm ? `Confirm: ${action}` : action}</DenButton>
      {confirm && <DenButton type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm(false)}>Cancel</DenButton>}
    </div>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </section>;
}
