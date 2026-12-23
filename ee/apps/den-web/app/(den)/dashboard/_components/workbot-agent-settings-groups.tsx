"use client";

import Link from "next/link";
import { Lock, Pencil } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AGENT_BRIEF_DAILY_CAP_MAX,
  AGENT_BRIEF_MAX,
  AGENT_CHECK_GATE_SKIP_AT_CHOICES,
  AGENT_CHECK_GATE_SKIP_AT_DEFAULT,
  AGENT_CHECK_EVERY_HOURS,
  AGENT_EXTRA_CHECKS_MAX,
  AGENT_SEND_CHECK_HOLD_AT_CHOICES,
  AGENT_SEND_CHECK_HOLD_AT_DEFAULT,
  type AgentBriefView,
  type WorkbotProactiveSettingsInput,
  type WorkbotProactiveView,
} from "@openwork/types/den/workbot-proactive";
import { DenButton } from "../../_components/ui/button";
import { DenSelect } from "../../_components/ui/select";
import { DenSwitch } from "../../_components/ui/switch";
import { DenTextarea } from "../../_components/ui/textarea";
import { HelpTip } from "./help-tip";
import { BriefPreview, CHECK_GATE_ROW, everyLabel, hourLabel, SEND_CHECK_ROW, ThresholdSelect } from "./workbot-agent-brief-panel";
import { AGENTS_SWITCH_LABEL, type AgentPolicyScope } from "./workbot-agent-scope";
import { useWorkbotDraft } from "./workbot-draft-guard";

export const AGENT_SETTING_HELP = {
  membersStart: "On: members get messages and can turn their agent off. Off: each member turns their agent on.",
  example: "A sample of the direct message a member gets in Slack from their agent. The names are made up, and it does not change with your instructions.",
  extraChecks: "Besides the schedule, an agent may ask for this many more checks a day, for example at 1:45 before a 2 PM meeting.",
} as const;

function Row({ label, labelId, help, note, children, testId }: { label: string; labelId?: string; help?: string; note?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div className="px-6 py-3" data-testid={testId}>
      <div className="flex min-h-[42px] flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5">
          <span id={labelId} className="text-[13px] font-medium text-gray-900">{label}</span>
          {help ? <HelpTip label={label}>{help}</HelpTip> : null}
        </span>
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">{children}</div>
      </div>
      {note ? (
        <p className="mt-1 flex items-center gap-1.5 text-[12px] text-gray-500">
          <Lock size={12} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
          <span>{note}</span>
        </p>
      ) : null}
    </div>
  );
}

function InstructionsRow({ brief, locked, onSave, onSaveDraft }: {
  brief: AgentBriefView;
  locked: boolean;
  onSave: (text: string) => void;
  onSaveDraft?: (text: string) => Promise<void>;
}) {
  const id = useId();
  const guarded = onSaveDraft !== undefined;
  const [draft, setDraft] = useState<{ text: string; initialText: string } | null>(null);
  const pendingDraft = useRef<Promise<boolean> | null>(null);
  useEffect(() => {
    if (!guarded) setDraft(null);
  }, [brief.text, guarded]);
  const editing = draft !== null;
  const isDefault = (draft?.text ?? brief.text).trim() === brief.defaultText.trim();
  const changed = editing && draft.text.trim() !== (guarded ? draft.initialText : brief.text).trim();
  const discard = () => setDraft(null);
  const updateDraft = (text: string) => setDraft((current) => current ? { ...current, text } : current);

  function saveDraft(): Promise<boolean> {
    if (pendingDraft.current) return pendingDraft.current;
    const text = draft?.text.trim();
    if (!onSaveDraft || !text || locked) return Promise.resolve(false);
    const save = onSaveDraft(text).then(() => {
      discard();
      return true;
    }, () => false).finally(() => {
      pendingDraft.current = null;
    });
    pendingDraft.current = save;
    return save;
  }

  useWorkbotDraft(guarded && changed, saveDraft, discard);
  return (
    <div className="grid gap-2 px-6 py-4" data-testid="workbot-agent-brief-text" data-editing={editing}>
      <div className="flex min-h-[28px] items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5">
          <label htmlFor={editing ? id : undefined} className="text-[13px] font-medium text-gray-900">Agent instructions</label>
          {isDefault ? <span className="text-[12px] text-gray-500">Default</span> : null}
        </span>
        {editing ? null : (
          <DenButton variant="secondary" size="xs" icon={Pencil} disabled={locked} onClick={() => setDraft({ text: brief.text, initialText: brief.text })} data-testid="workbot-agent-brief-edit">Edit</DenButton>
        )}
      </div>
      {editing ? (
        <>
          <DenTextarea id={id} autoFocus rows={Math.min(14, Math.max(6, draft.text.split("\n").length + 1))} maxLength={AGENT_BRIEF_MAX} value={draft.text} disabled={locked}
            className="text-[13px] leading-5" onChange={(event) => updateDraft(event.target.value)} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {isDefault ? <span /> : <DenButton variant="ghost" size="xs" disabled={locked} onClick={() => updateDraft(brief.defaultText)}>Reset to default</DenButton>}
            <span className="flex gap-2">
              <DenButton variant="secondary" size="sm" disabled={guarded && locked} onClick={discard}>{guarded ? "Discard" : "Cancel"}</DenButton>
              <DenButton size="sm" disabled={locked || !changed || !draft.text.trim()}
                onClick={() => { if (guarded) void saveDraft(); else onSave(draft.text.trim()); }}>Save instructions</DenButton>
            </span>
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap rounded-xl bg-gray-50 px-4 py-3 text-[13px] leading-5 text-gray-700">{brief.text}</p>
      )}
    </div>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={title ? headingId : undefined} className="grid gap-2">
      {title ? <h3 id={headingId} className="px-1 text-[13px] font-medium text-gray-500">{title}</h3> : null}
      <div className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-100 bg-white">{children}</div>
    </section>
  );
}

export function WorkbotAgentSettingsGroups({ view, canManage, saving, onChange, onSaveInstructions, connectorsHref, switchLabel = AGENTS_SWITCH_LABEL, scope = { kind: "everyone" } }: {
  view: WorkbotProactiveView;
  canManage: boolean;
  saving: boolean;
  onChange: (change: WorkbotProactiveSettingsInput) => void;
  onSaveInstructions?: (text: string) => Promise<void>;
  switchLabel?: string;
  connectorsHref: string;
  scope?: AgentPolicyScope;
}) {
  const ids = { every: useId(), hours: useId(), days: useId(), cap: useId(), extra: useId(), holdAt: useId(), skipAt: useId() };
  const { settings, brief, slackReady, runnerReady } = view;
  const locked = !canManage || saving;
  const switchNote = !runnerReady
    ? "Needs the headless runner. Ask your deployment administrator."
    : !settings.destination
      ? "Turn on Send messages in Slack first."
      : !slackReady
        ? "Needs the Slack app first."
        : null;

  return (
    <div className="grid gap-5" data-testid="workbot-proactive-panel" data-mode="brief" data-layout="groups">
      <Group>
        <Row label={switchLabel} testId="workbot-proactive-enabled" note={switchNote}>
          <DenSwitch aria-label={switchLabel} checked={settings.enabled} disabled={locked || (Boolean(switchNote) && !settings.enabled)} onChange={(enabled) => onChange({ enabled })} />
        </Row>
        <Row label="On for members by default" help={AGENT_SETTING_HELP.membersStart} testId="workbot-proactive-members">
          <DenSwitch aria-label="On for members by default" checked={settings.membersStart === "opted_in"} disabled={locked}
            onChange={(on) => onChange({ membersStart: on ? "opted_in" : "opted_out" })} />
        </Row>
      </Group>

      <Group title="Messages">
        <Row
          label="Send messages in Slack"
          testId="workbot-proactive-destination"
          note={slackReady ? null : (
            <>
              Needs the Slack app.{" "}
              <Link href={connectorsHref} className="rounded text-gray-700 underline underline-offset-2 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">
                Set it up in Connectors
              </Link>
            </>
          )}
        >
          <img src="/integrations/slack.svg" alt="" className="h-4 w-4" />
          <DenSwitch aria-label="Send messages in Slack" checked={settings.destination === "workbot_dm"} disabled={locked}
            onChange={(on) => onChange({ destination: on ? "workbot_dm" : null })} />
        </Row>
        <Row label="Daily message limit" labelId={ids.cap} testId="workbot-agent-brief-cap">
          <div className="w-36">
            <DenSelect aria-labelledby={ids.cap} menuWidth="trigger" value={String(brief.dailyCap)} disabled={locked}
              onChange={(event) => onChange({ brief: { dailyCap: Number(event.target.value) } })}>
              {Array.from({ length: AGENT_BRIEF_DAILY_CAP_MAX }, (_, index) => index + 1).map((cap) => <option key={cap} value={String(cap)}>{`${cap} a day`}</option>)}
            </DenSelect>
          </div>
        </Row>
        {view.sendCheck ? (
          <Row label={SEND_CHECK_ROW.label} help={SEND_CHECK_ROW.help} testId="workbot-agent-send-check" note={view.sendCheck.ready ? null : SEND_CHECK_ROW.notReady}>
            <DenSwitch aria-label={SEND_CHECK_ROW.label} checked={settings.sendCheck === true} disabled={locked || (!view.sendCheck.ready && settings.sendCheck !== true)}
              onChange={(sendCheck) => onChange({ sendCheck })} />
          </Row>
        ) : null}
        {view.sendCheck && settings.sendCheck ? (
          <Row label={SEND_CHECK_ROW.thresholdLabel} labelId={ids.holdAt} help={SEND_CHECK_ROW.thresholdHelp} testId="workbot-agent-send-check-threshold">
            <ThresholdSelect labelledBy={ids.holdAt} choices={AGENT_SEND_CHECK_HOLD_AT_CHOICES} value={settings.sendCheckThreshold} fallback={AGENT_SEND_CHECK_HOLD_AT_DEFAULT}
              disabled={locked} onChange={(sendCheckThreshold) => onChange({ sendCheckThreshold })} />
          </Row>
        ) : null}
      </Group>

      <Group title="Schedule">
        <Row label="Check for updates" labelId={ids.every} testId="workbot-agent-brief-rhythm">
          <div className="w-40">
            <DenSelect aria-labelledby={ids.every} menuWidth="trigger" value={String(brief.checkEveryHours)} disabled={locked}
              onChange={(event) => {
                const hours = AGENT_CHECK_EVERY_HOURS.find((value) => String(value) === event.target.value);
                if (hours) onChange({ brief: { checkEveryHours: hours } });
              }}>
              {AGENT_CHECK_EVERY_HOURS.map((hours) => <option key={hours} value={String(hours)}>{everyLabel(hours)}</option>)}
            </DenSelect>
          </div>
        </Row>
        <Row label="Working hours" labelId={ids.hours} testId="workbot-agent-brief-hours">
          <div className="w-28">
            <DenSelect aria-label="Start of the workday" menuWidth="trigger" value={String(settings.startHour)} disabled={locked}
              onChange={(event) => onChange({ startHour: Number(event.target.value) })}>
              {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={String(hour)} disabled={hour >= settings.endHour}>{hourLabel(hour)}</option>)}
            </DenSelect>
          </div>
          <span className="text-[13px] text-gray-500">to</span>
          <div className="w-28">
            <DenSelect aria-label="End of the workday" menuWidth="trigger" value={String(settings.endHour)} disabled={locked}
              onChange={(event) => onChange({ endHour: Number(event.target.value) })}>
              {Array.from({ length: 24 }, (_, index) => index + 1).map((hour) => <option key={hour} value={String(hour)} disabled={hour <= settings.startHour}>{hourLabel(hour)}</option>)}
            </DenSelect>
          </div>
        </Row>
        <Row label="Working days" labelId={ids.days} testId="workbot-agent-brief-days">
          <div className="w-36">
            <DenSelect aria-labelledby={ids.days} menuWidth="trigger" value={settings.workingDays} disabled={locked}
              onChange={(event) => onChange({ workingDays: event.target.value === "everyday" ? "everyday" : "weekdays" })}>
              <option value="weekdays">Weekdays</option>
              <option value="everyday">Every day</option>
            </DenSelect>
          </div>
        </Row>
        <Row label="Extra checks" labelId={ids.extra} help={AGENT_SETTING_HELP.extraChecks} testId="workbot-agent-brief-extra">
          <div className="w-36">
            <DenSelect aria-labelledby={ids.extra} menuWidth="trigger" value={String(brief.extraChecksPerDay)} disabled={locked}
              onChange={(event) => onChange({ brief: { extraChecksPerDay: Number(event.target.value) } })}>
              {Array.from({ length: AGENT_EXTRA_CHECKS_MAX + 1 }, (_, count) => <option key={count} value={String(count)}>{count === 0 ? "None" : `${count} a day`}</option>)}
            </DenSelect>
          </div>
        </Row>
        {view.checkGate ? (
          <Row label={CHECK_GATE_ROW.label} help={CHECK_GATE_ROW.help} testId="workbot-agent-check-gate">
            <DenSwitch aria-label={CHECK_GATE_ROW.label} checked={settings.checkGate === true} disabled={locked} onChange={(checkGate) => onChange({ checkGate })} />
          </Row>
        ) : null}
        {view.checkGate && settings.checkGate ? (
          <Row label={CHECK_GATE_ROW.thresholdLabel} labelId={ids.skipAt} help={CHECK_GATE_ROW.thresholdHelp} testId="workbot-agent-check-gate-threshold">
            <ThresholdSelect labelledBy={ids.skipAt} choices={AGENT_CHECK_GATE_SKIP_AT_CHOICES} value={settings.checkGateThreshold} fallback={AGENT_CHECK_GATE_SKIP_AT_DEFAULT}
              disabled={locked} onChange={(checkGateThreshold) => onChange({ checkGateThreshold })} />
          </Row>
        ) : null}
      </Group>

      <Group>
        <InstructionsRow brief={brief} locked={locked} onSave={(text) => onChange({ brief: { text } })} onSaveDraft={onSaveInstructions} />
        <div className="grid gap-3 px-6 py-4" data-testid="workbot-proactive-preview-row">
          <span className="flex items-center gap-1.5">
            <span className="text-[13px] font-medium text-gray-900">Example message</span>
            <HelpTip label="Example message">{AGENT_SETTING_HELP.example}</HelpTip>
          </span>
          <BriefPreview />
        </div>
      </Group>
    </div>
  );
}
