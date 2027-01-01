"use client";

import { useState } from "react";
import { createAuditOperationContext } from "@openwork/types/den/audit";
import type { GatewayCredentialSet } from "@openwork/types/den/gateway";
import { PublicPart } from "@openwork/ui/modules";
import { DenButton } from "../../_components/ui/button";
import { DenSecretInput } from "../../_components/ui/secret-input";
import { DenNotice } from "../../_components/ui/notice";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { saveGatewayResource } from "./inference-provider-data";
import { replacementKeyRequest } from "./inference-provider-request";

export function GatewayKeyReplacement({ providerId, set, reload, disabled, named, onEditingChange }: {
  providerId: string;
  set: GatewayCredentialSet;
  reload: () => Promise<void>;
  disabled: boolean;
  named: boolean;
  onEditingChange: (active: boolean) => void;
}) {
  const { runReauthableAction } = useOrgDashboard();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const change = (next: boolean) => {
    setEditing(next);
    onEditingChange(next);
    setError(null);
    setSaved(false);
    setKey("");
  };
  async function replace() {
    if (disabled || pending || !key.trim()) return;
    setPending(true);
    setError(null);
    try {
      await runReauthableAction("save-inference-provider", async () => {
        await saveGatewayResource(providerId, set.id, replacementKeyRequest({ credential: { kind: "api_key", secret: key } }), createAuditOperationContext());
        change(false);
        await reload();
        setSaved(true);
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not replace this key.");
    } finally { setPending(false); }
  }
  return (
    <div className="mt-3 grid gap-2">
      <PublicPart path="dashboard.gateway.editor.credentials.key" value={{ disabled: disabled || pending, editing }}>
        <label className="block text-xs font-medium text-gray-700">
          {named ? `${set.name} · API key` : "API key"}
          <DenSecretInput saved replacing={editing} onReplacingChange={change} value={key} onChange={setKey}
            className="mt-1.5 font-mono text-xs" placeholder="Paste the new key" autoComplete="new-password"
            disabled={disabled || pending} replaceTestId="gateway-provider-replace-key" data-testid="gateway-provider-api-key" />
        </label>
      </PublicPart>
      {set.problem ? <PublicPart path="dashboard.gateway.editor.credentials.warning" value={{ problem: set.problem }}>
        <DenNotice tone="warning" presentation="inline" message={set.problem === "out_of_credit"
          ? "Out of credit. Add credit with the provider or replace this key."
          : "Key rejected. Replace this key to restore access to its models."} />
      </PublicPart> : null}
      {editing ? <PublicPart path="dashboard.gateway.editor.credentials.replace" value={{ disabled: disabled || pending || !key.trim() }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[var(--dls-text-secondary)]">Models, access and provider status stay the same.</span>
          <DenButton size="sm" type="button" disabled={disabled || !key.trim()} loading={pending}
            data-testid="gateway-provider-save-key" onClick={() => void replace()}>Save key only</DenButton>
        </div>
      </PublicPart> : null}
      {error || (saved && !set.problem) ? <PublicPart path="dashboard.gateway.editor.credentials.result" value={{ saved }}>
        <DenNotice presentation="inline" tone={error ? "error" : "success"} message={error ?? "Key saved. The next request will use it."} />
      </PublicPart> : null}
    </div>
  );
}
