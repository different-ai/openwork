"use client";

import { COMPACT_INPUT_CLASS } from "../../_components/ui/dashboard-styles";
import Link from "next/link";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { WorkbotSettings } from "@openwork/types/den/workbot-settings";
import { WORKBOT_TEAM_NAME_MAX_LENGTH, type WorkbotTeamSettingsTeam, type WorkbotTeamSettingsWrite } from "@openwork/types/den/workbot-team-settings";
import { DenButton } from "../../_components/ui/button";
import { DenCombobox } from "../../_components/ui/combobox";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenSwitch } from "../../_components/ui/switch";
import {
  getBrandAppearanceRoute,
  getMcpConnectionsRoute,
  getOrgAccessFlags,
  type DenOrgContext,
} from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { HelpTip } from "./help-tip";
import { ConflictLine, ReadOnlyNotice, SavedUndoLine, ScopeChip, SettingRow, UseEveryonesButton } from "./scoped-setting";
import type { TeamScope } from "./team-scope";
import { agentPolicyRestoreChange, type AgentPolicyScope } from "./workbot-agent-scope";
import { useWorkbotDraft } from "./workbot-draft-guard";
import { WorkbotModelDiagnostics } from "./workbot-model-diagnostics";
import { workbotDisplayName } from "./workbot-model-options";
import { useSaveWorkbotProactive, useWorkbotProactive, type AgentPolicyView } from "./workbot-proactive-data";
import { WorkbotProactiveHealthSection } from "./workbot-proactive-health";
import { WorkbotProactiveSection } from "./workbot-proactive-section";
import { AgentCalendarPolicy, calendarStateLine } from "./workbot-proactive-sources";
import { useSaveWorkbotModel, useWorkbotSettings } from "./workbot-settings-data";
import { WorkbotSettingsTabs } from "./workbot-settings-tabs";
import { WORKBOT_SETTING_HELP, workbotSettingsParts, type WorkbotAgentsPart, type WorkbotSettingsParts, type WorkbotSettingsTab } from "./workbot-settings-tabs-model";
import { useSaveWorkbotEveryoneSettings, useSaveWorkbotTeamSettings, useWorkbotTeamSettings } from "./workbot-team-settings-data";
import {
  WORKBOT_AGENTS_LABEL,
  WORKBOT_CONFLICT_SETTING,
  workbotAgentsShown,
  workbotEveryoneSavedMessage,
  workbotModelPickerChoice,
  workbotModelPickerOptions,
  workbotModelPickerValue,
  workbotOffLine,
  workbotOnOffLabel,
  workbotTeamAgentsChanged,
  workbotTeamAgentsSavedMessage,
  workbotTeamCalendarChanged,
  workbotTeamEnabled,
  workbotTeamModel,
  workbotTeamNameToSave,
  workbotTeamRow,
  workbotTeamSavedMessage,
  workbotTeamsOnCount,
  type WorkbotEveryoneChange,
} from "./workbot-team-settings-presentation";

type TeamSettingsQuery = ReturnType<typeof useWorkbotTeamSettings>;
type ModelsQuery = ReturnType<typeof useWorkbotSettings>;
type RowsProps = { orgId: string; orgSlug: string | null; view: TeamSettingsQuery; models: ModelsQuery; canEdit: boolean; parts: WorkbotSettingsParts; standalone: boolean };
type TeamOnlyScope = Extract<TeamScope, { kind: "team" }>;

export function workbotTabVisible(orgContext: DenOrgContext | null): boolean {
  if (!orgContext) return false;
  const access = getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions);
  return access.canViewModelsSettings || access.canManageModelsSettings;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function WorkbotPanel({ scope, policyOnly = false, standalone = false }: { scope: TeamScope; policyOnly?: boolean; standalone?: boolean }) {
  const { orgContext, orgId: scopedOrgId, orgSlug } = useOrgDashboard();
  const orgId = scopedOrgId ?? "";
  const visible = workbotTabVisible(orgContext);
  const view = useWorkbotTeamSettings(orgId, visible);
  const models = useWorkbotSettings(orgId, !policyOnly && visible && Boolean(orgId));
  const [tab, setTab] = useState<WorkbotSettingsTab>("general");
  if (!orgContext || !visible) return null;
  const tabs = !standalone && Boolean(view.data && workbotAgentsShown(view.data));
  const parts = workbotSettingsParts(tabs, tab);
  const canManage = getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions).canManageModelsSettings;
  const canEdit = canManage && (view.data?.canEdit ?? true);

  if (policyOnly && scope.kind === "everyone") return (
    <div className="grid gap-3" data-testid="workbot-policy">
      {canEdit ? null : <ReadOnlyNotice permission="inference.manage" />}
      <EveryoneWorkbotSettings policyOnly standalone={false} scope={scope} orgId={orgId} orgSlug={orgSlug} view={view} models={models} canEdit={canEdit} parts={parts} />
    </div>
  );
  return (
    <div className="grid gap-3" data-testid="team-workbot">
      {canEdit ? null : <ReadOnlyNotice permission="inference.manage" />}
      {view.isError ? (
        <DenNotice
          tone="error"
          message={errorMessage(view.error, "Couldn't load Workbot's settings.")}
          action={<DenButton variant="secondary" size="sm" loading={view.isFetching} onClick={() => void view.refetch()}>Try again</DenButton>}
        />
      ) : null}
      {!view.isError && models.isError ? (
        <DenNotice
          tone="error"
          message={errorMessage(models.error, "Couldn't load Workbot's models.")}
          action={<DenButton variant="secondary" size="sm" loading={models.isFetching} onClick={() => void models.refetch()}>Try again</DenButton>}
        />
      ) : null}
      {!view.isError && models.data && !models.data.runnerReachable ? (
        <DenNotice
          tone="error"
          message="Couldn't reach Workbot's models, so the model can't be changed right now."
          action={<DenButton variant="secondary" size="sm" loading={models.isFetching} onClick={() => void models.refetch()}>Try again</DenButton>}
        />
      ) : null}
      {tabs ? <WorkbotSettingsTabs activeTab={tab} onChange={setTab} /> : null}
      {scope.kind === "team"
        ? <TeamWorkbotSettings key={scope.teamId} scope={scope} orgId={orgId} orgSlug={orgSlug} view={view} models={models} canEdit={canEdit} parts={parts} standalone={standalone} />
        : <EveryoneWorkbotSettings scope={scope} orgId={orgId} orgSlug={orgSlug} view={view} models={models} canEdit={canEdit} parts={parts} standalone={standalone} />}
    </div>
  );
}

function SwitchSkeleton() {
  return <DenSkeleton className="h-6 w-10 rounded-full" data-testid="team-workbot-skeleton" />;
}

function FieldSkeleton({ className }: { className: string }) {
  return <DenSkeleton className={`h-10 max-w-full ${className}`} data-testid="team-workbot-skeleton" />;
}

function Unavailable() {
  return <span className="text-[13px] text-gray-500">Unavailable</span>;
}

function WorkbotSwitch({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <span className="text-[13px] text-gray-600" aria-hidden="true" data-testid="team-workbot-enabled-label">{workbotOnOffLabel(checked)}</span>
      <DenSwitch aria-label="Workbot" checked={checked} disabled={disabled} onChange={onChange} testId="team-workbot-enabled" />
    </span>
  );
}

function WorkbotModelPicker({ saved, settings, disabled, onPick }: {
  saved: string | null;
  settings: WorkbotSettings;
  disabled: boolean;
  onPick: (model: string | null) => void;
}) {
  const value = workbotModelPickerValue(saved, settings);
  return (
    <div className="w-80 min-w-0 max-w-full" data-testid="team-workbot-model-picker">
      <DenCombobox
        className="h-8! text-[13px]!"
        ariaLabel="Default model"
        value={value}
        options={workbotModelPickerOptions(settings, saved)}
        disabled={disabled || !settings.runnerReachable}
        placeholder="Choose a model"
        searchPlaceholder="Search models"
        emptyLabel="No models match"
        onChange={(next) => {
          if (next !== value) onPick(workbotModelPickerChoice(next));
        }}
      />
    </div>
  );
}

function CalendarRow({ orgId, scope, canEdit, chip }: { orgId: string; scope: AgentPolicyScope; canEdit: boolean; chip?: ReactNode }) {
  const labelId = useId();
  const policy = useWorkbotProactive(orgId, Boolean(orgId), scope);
  const save = useSaveWorkbotProactive(orgId, scope);
  return (
    <SettingRow flush
      label="Calendar"
      labelId={labelId}
      stateLine={policy.data ? <span data-testid="team-workbot-calendar-state">{calendarStateLine(policy.data)}</span> : null}
    >
      {policy.isError ? <Unavailable /> : !policy.data ? <FieldSkeleton className="w-44" /> : (
        <>
          {chip}
          <AgentCalendarPolicy view={policy.data} disabled={!canEdit || save.isPending} onChange={(change) => save.mutate(change)} />
        </>
      )}
      {save.isError ? <span role="alert" className="basis-full text-right text-[13px] text-red-700">{errorMessage(save.error, "Couldn't save. Try again.")}</span> : null}
    </SettingRow>
  );
}

function GeneralSection({ standalone, children }: { standalone: boolean; children: ReactNode }) {
  const headingId = useId();
  if (!standalone) return children;
  return (
    <section aria-labelledby={headingId} className="grid gap-2">
      <h2 id={headingId} className="px-1 text-[13px] font-medium text-gray-500">General</h2>
      {children}
    </section>
  );
}

function EveryoneWorkbotSettings({ scope, orgId, orgSlug, view, models, canEdit, parts, standalone, policyOnly }: RowsProps & { scope: TeamScope; policyOnly?: boolean }) {
  const ids = { enabled: useId(), model: useId(), name: useId() };
  const saveEveryone = useSaveWorkbotEveryoneSettings(orgId);
  const saveModel = useSaveWorkbotModel(orgId);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ change: WorkbotEveryoneChange; undo: WorkbotEveryoneChange } | null>(null);
  const pending = saveEveryone.isPending || saveModel.isPending;
  const data = view.data;
  const settings = models.data;

  async function store(change: WorkbotEveryoneChange, undo: WorkbotEveryoneChange) {
    setSaveError(null);
    setSaved(null);
    try {
      if ("enabled" in change) await saveEveryone.mutateAsync(change);
      else await saveModel.mutateAsync(change.model);
      setSaved({ change, undo });
    } catch (error) {
      setSaveError(errorMessage(error, "Couldn't save Workbot's settings. Try again."));
    }
  }

  return (
    <>
      {parts.general ? (<GeneralSection standalone={standalone}>
      <div className="divide-y divide-[var(--den-list-line)] border-y border-[var(--den-list-line)]" data-section="everyone-workbot-settings">
        <SettingRow flush
          label={policyOnly ? "Workbot for Everyone" : "Workbot"}
          labelId={ids.enabled}
          aside={<HelpTip label="Workbot">{WORKBOT_SETTING_HELP.enabled}</HelpTip>}
          stateLine={data && !data.organization.enabled ? <span data-testid="team-workbot-off">{workbotOffLine(scope, workbotTeamsOnCount(data))}</span> : null}
        >
          {view.isError ? <Unavailable /> : !data ? <SwitchSkeleton /> : (
            <>
              <WorkbotSwitch
                checked={data.organization.enabled}
                disabled={!canEdit || pending}
                onChange={(enabled) => void store({ enabled }, { enabled: data.organization.enabled })}
              />
            </>
          )}
        </SettingRow>
        {policyOnly ? null : <>
        <SettingRow flush label="Default model" labelId={ids.model}>
          {view.isError || models.isError ? <Unavailable /> : !data || !settings ? <FieldSkeleton className="w-80" /> : (
            <>
              <WorkbotModelPicker
                saved={settings.model}
                settings={settings}
                disabled={!canEdit || pending}
                onPick={(model) => void store({ model }, { model: settings.model })}
              />
            </>
          )}
        </SettingRow>
        {standalone && data && settings && !view.isError && !models.isError ? (
          <WorkbotModelDiagnostics orgId={orgId} canEdit={canEdit && !pending} />
        ) : null}
        <SettingRow flush label="Name" labelId={ids.name}>
          {view.isError ? <Unavailable /> : !data ? <FieldSkeleton className="w-40" /> : (
            <>
              <span className="text-[13px] text-gray-900" data-testid="team-workbot-everyone-name">{workbotDisplayName(data.organization.name)}</span>
              <Link
                href={getBrandAppearanceRoute(orgSlug)}
                className="rounded text-[13px] text-gray-500 underline-offset-2 hover:text-gray-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900"
              >
                Change in Brand appearance
              </Link>
            </>
          )}
        </SettingRow>
        {data && workbotAgentsShown(data) ? (
          <CalendarRow orgId={orgId} scope={scope} canEdit={canEdit} />
        ) : null}
        </>}
      </div>

      {saveError ? <p role="alert" className="px-1 text-[13px] text-red-700">{saveError}</p> : null}
      {saved ? (
        <SavedUndoLine message={workbotEveryoneSavedMessage(saved.change, settings)} pending={pending} onUndo={() => void store(saved.undo, saved.change)} />
      ) : null}
      </GeneralSection>) : null}
      {!policyOnly && parts.agents && data && workbotAgentsShown(data) ? (
        <EveryoneMembersAgents scope={scope} orgId={orgId} orgSlug={orgSlug} canEdit={canEdit} show={parts.agents} standalone={standalone} />
      ) : null}
    </>
  );
}

function EveryoneMembersAgents({ scope, orgId, orgSlug, canEdit, show, standalone }: {
  show: WorkbotAgentsPart;
  scope: TeamScope;
  orgId: string;
  orgSlug: string | null;
  canEdit: boolean;
  standalone: boolean;
}) {
  return (
    <div className={show === "all" ? "mt-3" : undefined} data-testid="team-workbot-agents">
      <WorkbotProactiveSection
        orgId={orgId}
        scope={scope}
        show={show}
        compact={standalone}
        canManage={canEdit}
        connectorsHref={getMcpConnectionsRoute(orgSlug)}
      />
      {show === "sources" ? null : <div className="mt-6"><WorkbotProactiveHealthSection orgId={orgId} /></div>}
    </div>
  );
}

function TeamMembersAgents({ scope, orgId, orgSlug, row, canEdit, show, standalone }: {
  show: WorkbotAgentsPart;
  scope: TeamOnlyScope;
  orgId: string;
  orgSlug: string | null;
  row: Pick<WorkbotTeamSettingsTeam, "agent">;
  canEdit: boolean;
  standalone: boolean;
}) {
  const policy = useWorkbotProactive(orgId, Boolean(orgId), scope);
  const savePolicy = useSaveWorkbotProactive(orgId, scope);
  const saveTeam = useSaveWorkbotTeamSettings(orgId);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ now: "everyone"; previous: AgentPolicyView } | { now: "own" } | null>(null);
  const pending = saveTeam.isPending || savePolicy.isPending;
  const changed = workbotTeamAgentsChanged(row, policy.data);

  async function followEveryone() {
    const previous = policy.data;
    if (!previous) return;
    setSaveError(null);
    setSaved(null);
    try {
      await saveTeam.mutateAsync({ teamId: scope.teamId, change: { agent: { inherit: true } } });
      setSaved({ now: "everyone", previous });
    } catch (error) {
      setSaveError(errorMessage(error, "Couldn't save this team's Workbot settings. Try again."));
    }
  }

  async function restore(previous: AgentPolicyView) {
    setSaveError(null);
    try {
      const current = await policy.refetch();
      if (current.isError || !current.data) throw new Error("Couldn't load Everyone's settings. Try again.");
      await savePolicy.mutateAsync(agentPolicyRestoreChange(previous, current.data));
      setSaved({ now: "own" });
    } catch (error) {
      setSaveError(errorMessage(error, "Couldn't save this team's Workbot settings. Try again."));
    }
  }

  return (
    <div className={show === "all" ? "mt-3" : undefined} data-testid="team-workbot-agents">
      <WorkbotProactiveSection
        orgId={orgId}
        scope={scope}
        show={show}
        compact={standalone}
        canManage={canEdit}
        connectorsHref={getMcpConnectionsRoute(orgSlug)}
        busy={pending}
        onEdit={() => {
          setSaveError(null);
          setSaved(null);
        }}
        headerAside={(
          <>
            <ScopeChip scope={scope} changed={changed} />
            {canEdit && changed ? (
              <UseEveryonesButton settingLabel={WORKBOT_AGENTS_LABEL} disabled={pending || !policy.data} onClick={() => void followEveryone()} />
            ) : null}
          </>
        )}
        belowHeader={saveError || saved ? (
          <>
            {saveError ? <p role="alert" className="px-1 text-[13px] text-red-700">{saveError}</p> : null}
            {saved ? (
              <SavedUndoLine
                message={workbotTeamAgentsSavedMessage(saved.now)}
                pending={pending}
                onUndo={() => void (saved.now === "everyone" ? restore(saved.previous) : followEveryone())}
              />
            ) : null}
          </>
        ) : null}
      />
    </div>
  );
}

function TeamWorkbotSettings({ scope, orgId, orgSlug, view, models, canEdit, parts, standalone }: RowsProps & { scope: TeamOnlyScope }) {
  const ids = { enabled: useId(), model: useId(), name: useId() };
  const save = useSaveWorkbotTeamSettings(orgId);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ change: WorkbotTeamSettingsWrite; undo: WorkbotTeamSettingsWrite } | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);

  const data = view.data;
  const settings = models.data;
  const row = data ? workbotTeamRow(data, scope) : null;
  const disabled = !canEdit || save.isPending;
  const shownName = row && !row.name.inherit ? row.name.value : workbotDisplayName(data?.organization.name);
  const nameToSave = nameDraft === null ? null : workbotTeamNameToSave(nameDraft, shownName);
  const drafting = nameDraft !== null && nameDraft.trim() !== shownName;

  async function store(change: WorkbotTeamSettingsWrite, undo: WorkbotTeamSettingsWrite): Promise<boolean> {
    setSaveError(null);
    setSaved(null);
    try {
      await save.mutateAsync({ teamId: scope.teamId, change });
      setSaved({ change, undo });
      return true;
    } catch (error) {
      setSaveError(errorMessage(error, "Couldn't save this team's Workbot settings. Try again."));
      return false;
    }
  }

  function discardName() {
    setNameDraft(null);
  }

  async function saveName(): Promise<boolean> {
    if (disabled || view.isError || !row || nameToSave === null) return false;
    if (!(await store({ name: { inherit: false, value: nameToSave } }, { name: row.name }))) return false;
    discardName();
    return true;
  }

  function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveName();
  }

  useWorkbotDraft(standalone && drafting, saveName, discardName);

  return (
    <>
      {parts.general ? (<GeneralSection standalone={standalone}>
      <div className="divide-y divide-[var(--den-list-line)] border-y border-[var(--den-list-line)]" data-section="team-workbot-settings">
        <SettingRow flush
          label="Workbot"
          labelId={ids.enabled}
          aside={<HelpTip label="Workbot">{WORKBOT_SETTING_HELP.enabled}</HelpTip>}
          stateLine={data && row && !workbotTeamEnabled(data, row) ? <span data-testid="team-workbot-off">{workbotOffLine(scope)}</span> : null}
        >
          {view.isError ? <Unavailable /> : !data || !row ? <SwitchSkeleton /> : (
            <>
              <ScopeChip scope={scope} changed={!row.enabled.inherit} />
              {canEdit && !row.enabled.inherit ? (
                <UseEveryonesButton settingLabel="Workbot" disabled={save.isPending} onClick={() => void store({ enabled: { inherit: true } }, { enabled: row.enabled })} />
              ) : null}
              <WorkbotSwitch
                checked={workbotTeamEnabled(data, row)}
                disabled={disabled}
                onChange={(value) => void store({ enabled: { inherit: false, value } }, { enabled: row.enabled })}
              />
            </>
          )}
        </SettingRow>
        <SettingRow flush label="Default model" labelId={ids.model}>
          {view.isError ? <Unavailable /> : !data || !row ? <FieldSkeleton className="w-80" /> : (
            <>
              <ScopeChip scope={scope} changed={!row.model.inherit} />
              {canEdit && !row.model.inherit ? (
                <UseEveryonesButton settingLabel="Default model" disabled={save.isPending} onClick={() => void store({ model: { inherit: true } }, { model: row.model })} />
              ) : null}
              {models.isError ? <Unavailable /> : !settings ? <FieldSkeleton className="w-80" /> : (
                <WorkbotModelPicker
                  saved={workbotTeamModel(data, row)}
                  settings={settings}
                  disabled={disabled}
                  onPick={(value) => void store({ model: { inherit: false, value } }, { model: row.model })}
                />
              )}
            </>
          )}
        </SettingRow>
        <SettingRow flush label="Name" labelId={ids.name}>
          {view.isError ? <Unavailable /> : !data || !row ? <FieldSkeleton className="w-64" /> : (
            <>
              <ScopeChip scope={scope} changed={!row.name.inherit} />
              {canEdit && !row.name.inherit && !drafting ? (
                <UseEveryonesButton
                  settingLabel="Name"
                  disabled={save.isPending}
                  onClick={() => {
                    discardName();
                    void store({ name: { inherit: true } }, { name: row.name });
                  }}
                />
              ) : null}
              <form className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2" aria-label="Workbot's name for this team" onSubmit={submitName}>
                <div className="w-64 min-w-0 max-w-full">
                  <DenInput
                    className={COMPACT_INPUT_CLASS}
                    type="text"
                    aria-labelledby={ids.name}
                    value={nameDraft ?? shownName}
                    maxLength={WORKBOT_TEAM_NAME_MAX_LENGTH}
                    autoComplete="off"
                    disabled={disabled}
                    data-testid="team-workbot-name-input"
                    onChange={(event) => setNameDraft(event.target.value)}
                  />
                </div>
                {drafting ? (
                  <>
                    <DenButton variant="secondary" size="sm" disabled={save.isPending} onClick={discardName}>Discard</DenButton>
                    <DenButton type="submit" size="sm" loading={save.isPending} disabled={nameToSave === null}>Save name</DenButton>
                  </>
                ) : null}
              </form>
            </>
          )}
        </SettingRow>
        {data && row && workbotAgentsShown(data) ? (
          <CalendarRow orgId={orgId} scope={scope} canEdit={canEdit} chip={<ScopeChip scope={scope} changed={workbotTeamCalendarChanged(data, row)} />} />
        ) : null}
        <ConflictLine flush count={row?.conflictingMemberCount ?? 0} setting={WORKBOT_CONFLICT_SETTING} testId="team-workbot-conflicts" />
      </div>

      {saveError ? <p role="alert" className="px-1 text-[13px] text-red-700">{saveError}</p> : null}
      {saved ? (
        <SavedUndoLine message={workbotTeamSavedMessage(saved.change, settings)} pending={save.isPending} onUndo={() => void store(saved.undo, saved.change)} />
      ) : null}
      </GeneralSection>) : null}
      {parts.agents && data && row && workbotAgentsShown(data) ? (
        <TeamMembersAgents scope={scope} orgId={orgId} orgSlug={orgSlug} row={row} canEdit={canEdit} show={parts.agents} standalone={standalone} />
      ) : null}
    </>
  );
}
