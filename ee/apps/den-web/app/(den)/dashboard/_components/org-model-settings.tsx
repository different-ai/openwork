"use client";

import { useId, useState } from "react";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import { DenSelect } from "../../_components/ui/select";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenSwitch } from "../../_components/ui/switch";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { createDesktopPolicy, updateDesktopPolicy, useOrgDesktopPolicies } from "./desktop-policy-data";
import { personalKeyAudience, readModelAccessState, saveOrgModelSettings, withPersonalKeyAudience, type ModelSettings } from "./model-access-policy";
import { ReadOnlyNotice, SavedUndoLine, SettingRow } from "./scoped-setting";

const keyOutcome = {
  everyone: "Everyone can add their own API keys.",
  admins: "Only owners and admins can add their own API keys.",
  none: "No one can add their own API keys.",
};

export function ModelSettingsRows({ value, disabled, onChange }: {
  value: ModelSettings;
  disabled: boolean;
  onChange: (next: ModelSettings, outcome: string) => void;
}) {
  const id = useId();
  return (
    <div className="divide-y divide-[var(--den-list-line)] border-b border-[var(--den-list-line)]" data-testid="org-model-options">
      <SettingRow flush label="Who can add personal API keys?" labelId={`${id}-keys`}
        stateLine="The key owner pays for usage. This doesn’t change shared access.">
        <DenSelect aria-labelledby={`${id}-keys`} value={personalKeyAudience(value)} disabled={disabled}
          size="sm" className="min-w-80 max-w-full max-sm:min-w-[min(20rem,75vw)]" menuWidth="trigger" data-testid="personal-key-audience"
          onChange={(event) => {
            const choice = event.target.value;
            if (choice === "everyone" || choice === "admins" || choice === "none") {
              onChange(withPersonalKeyAudience(value, choice), keyOutcome[choice]);
            }
          }}>
          <option value="everyone">Everyone</option>
          <option value="admins">Owners and admins</option>
          <option value="none">No one</option>
        </DenSelect>
      </SettingRow>
      <SettingRow flush label="Local models" labelId={`${id}-local`}
        stateLine="Let members run models on their own computers with Ollama or LM Studio.">
        <DenSwitch aria-label="Local models" checked={value.localAllowed} disabled={disabled}
          onChange={(localAllowed) => onChange({ ...value, localAllowed }, `Local models are ${localAllowed ? "on" : "off"}.`)} />
      </SettingRow>
      <SettingRow flush label="Free starter model (Auto)" labelId={`${id}-auto`}
        stateLine="Let members fall back to OpenWork’s free model. Usage limits apply.">
        <DenSwitch aria-label="Free starter model (Auto)" checked={value.zenAllowed} disabled={disabled}
          onChange={(zenAllowed) => onChange({ ...value, zenAllowed }, `The free starter model is ${zenAllowed ? "on" : "off"}.`)} />
      </SettingRow>
    </div>
  );
}

export function OrgModelSettings({ orgId, canManage, entitled }: { orgId: string; canManage: boolean; entitled: boolean }) {
  const { runReauthableAction } = useOrgDashboard();
  const { desktopPolicies, busy, error, reloadPolicies } = useOrgDesktopPolicies(orgId, true);
  const state = readModelAccessState(desktopPolicies);
  const [pending, setPending] = useState<ModelSettings | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ previous: ModelSettings; message: string } | null>(null);
  const editable = canManage && entitled;

  async function store(next: ModelSettings, message: string, undo = false) {
    if (!editable || busy || pending || !state.defaultPolicy || error) return;
    setFailure(null);
    setSaved(null);
    setPending(next);
    try {
      await runReauthableAction("save-model-access", async () => {
        await saveOrgModelSettings(state, next, {
          createDesktopPolicy: (input) => createDesktopPolicy(input, orgId),
          updateDesktopPolicy: (policyId, input) => updateDesktopPolicy(policyId, input, orgId),
        });
      });
      if (!undo) setSaved({ previous: state, message });
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "Could not save model settings. Try again.");
    } finally {
      await reloadPolicies();
      setPending(null);
    }
  }

  if (error) return <DenNotice tone="error" message={error} action={<DenButton size="sm" variant="secondary" onClick={() => void reloadPolicies()}>Try again</DenButton>} />;
  if (!state.defaultPolicy && busy) return <DenSkeleton className="mt-3 h-32 w-full" aria-label="Loading model settings" />;
  if (!state.defaultPolicy) return <DenNotice tone="neutral" message="No default policy is available for this workspace." />;
  return (
    <div className="text-[13px] [&>p]:text-[var(--dls-text-secondary)]">
      {!canManage ? <ReadOnlyNotice permission="desktop_policies.manage" /> : !entitled ? <DenNotice tone="neutral" message="Read only. Changing these settings requires the Enterprise plan." /> : null}
      <ModelSettingsRows value={pending ?? state} disabled={!editable || busy || Boolean(pending)} onChange={(next, message) => void store(next, message)} />
      {failure && <DenNotice tone="error" message={failure} />}
      {pending ? <p className="pt-2 text-xs text-muted-foreground" role="status">Saving…</p> : saved ? (
        <SavedUndoLine message={`Saved. ${saved.message}`} onUndo={() => void store(saved.previous, "", true)} />
      ) : editable ? <p className="pt-2 text-xs text-muted-foreground">Changes save automatically and apply the next time members open OpenWork.</p> : null}
    </div>
  );
}
