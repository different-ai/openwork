/** @jsxImportSource react */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RemoteSessionAccessMode } from "@openwork/types/automations";
import type { RemoteSessionAccessState } from "@/app/lib/desktop";
import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";
import { t } from "@/i18n";
import { LayoutSection, LayoutSectionHeader, LayoutSectionTitle } from "../settings/settings-layout";

export const sessionAccessQueryKey = ["desktop", "remote-session-access"] as const;
const SESSION_ACCESS_REFRESH_MS = 5_000;
const HEADING = "settings.devices.session_heading";
const NOT_CONNECTED = "settings.devices.session_not_connected";

const CHOICES: ReadonlyArray<{ mode: RemoteSessionAccessMode; titleKey: string; descriptionKey: string }> = [
  { mode: "off", titleKey: "settings.devices.session_off", descriptionKey: "settings.devices.session_off_description" },
  { mode: "created", titleKey: "settings.devices.session_created", descriptionKey: "settings.devices.session_created_description" },
  { mode: "all", titleKey: "settings.devices.session_all", descriptionKey: "settings.devices.session_all_description" },
];

export function lockedReason(mode: RemoteSessionAccessMode, state: RemoteSessionAccessState): string | null {
  if (!state.connected) return t(NOT_CONNECTED);
  if (mode === "off") return null;
  if (state.ceiling === "off") return t("settings.devices.session_org_off");
  if (mode === "created") return null;
  if (!state.supported) return t("settings.devices.session_unsupported");
  if (state.ceiling === null) return t(NOT_CONNECTED);
  if (state.ceiling === "created") return t("settings.devices.session_org_created");
  return null;
}

function unchosenNote(state: RemoteSessionAccessState): string | null {
  if (!state.connected || state.mode !== null) return null;
  if (state.optIn) return t("settings.devices.session_not_allowed");
  return state.effective === "created" ? t("settings.devices.session_unchosen_created") : null;
}

function describeChoices(state: RemoteSessionAccessState) {
  let written: string | null = null;
  return CHOICES.map(choice => {
    const reason = lockedReason(choice.mode, state);
    const stored = state.mode === choice.mode;
    const note = reason === null ? null : stored ? t("settings.devices.session_not_in_effect", { reason }) : reason === written ? null : reason;
    if (note !== null) written = reason;
    return { ...choice, locked: reason !== null, note };
  });
}

export function SessionAccessSection() {
  const bridge = typeof window === "undefined" ? undefined : window.__OPENWORK_ELECTRON__?.remoteSessionAccess;
  if (!bridge?.get || !bridge.set) return null;
  return <SessionAccessChoices read={bridge.get} write={bridge.set} />;
}

function SessionAccessChoices({ read, write }: {
  read: () => Promise<RemoteSessionAccessState>;
  write: (mode: RemoteSessionAccessMode) => Promise<RemoteSessionAccessState>;
}) {
  const query = useQuery({ queryKey: sessionAccessQueryKey, queryFn: () => read(), refetchInterval: SESSION_ACCESS_REFRESH_MS, retry: false });
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = query.data;
  const shown = state?.connected ? state.mode ?? state.effective : null;
  const note = state ? unchosenNote(state) : null;
  async function choose(mode: RemoteSessionAccessMode) {
    setConfirming(false);
    setFailed(false);
    setSaving(true);
    try {
      await write(mode);
    } catch {
      setFailed(true);
    }
    await query.refetch();
    setSaving(false);
  }
  return <LayoutSection>
    <LayoutSectionHeader><LayoutSectionTitle>{t(HEADING)}</LayoutSectionTitle></LayoutSectionHeader>
    {query.isPending ? <div aria-label={t("settings.devices.session_checking")} className="h-12 animate-pulse rounded bg-muted motion-reduce:animate-none" /> : null}
    {query.isError && !state ? <div role="alert" className="flex flex-wrap items-center gap-3 text-sm"><span>{t("settings.devices.session_read_failed")}</span><Button size="sm" variant="outline" onClick={() => void query.refetch()}>{t("settings.devices.try_again")}</Button></div> : null}
    {state ? <RadioGroup aria-label={t(HEADING)} value={shown ?? ""} onValueChange={next => { if (next === "all") setConfirming(true); else if (next === "off" || next === "created") void choose(next); }}>
      {describeChoices(state).map(choice => <FieldLabel key={choice.mode} htmlFor={`session-access-${choice.mode}`}><Field orientation="horizontal">
        <RadioGroupItem
          id={`session-access-${choice.mode}`}
          value={choice.mode}
          disabled={saving || choice.locked}
          onClick={() => { if (state.mode === null && shown === choice.mode) void choose(choice.mode); }}
        />
        <FieldContent>
          <FieldTitle>{t(choice.titleKey)}</FieldTitle>
          <FieldDescription>{t(choice.descriptionKey)}</FieldDescription>
          {choice.note ? <FieldDescription data-testid={`session-access-reason-${choice.mode}`}>{choice.note}</FieldDescription> : null}
        </FieldContent>
      </Field></FieldLabel>)}
    </RadioGroup> : null}
    {note ? <p role="status" data-testid="session-access-unchosen" className="text-sm text-muted-foreground">{note}</p> : null}
    {failed ? <p role="alert" className="text-sm text-destructive">{t("settings.devices.session_change_failed")}</p> : null}
    <ConfirmModal
      open={confirming}
      title={t("settings.devices.session_confirm_title")}
      message={t("settings.devices.session_confirm_message")}
      confirmLabel={t("settings.devices.session_allow_all")}
      cancelLabel={t("common.cancel")}
      onConfirm={() => void choose("all")}
      onCancel={() => setConfirming(false)}
    />
  </LayoutSection>;
}
