"use client";

import { dashboardLocation } from "../../../_lib/dashboard-host";
import { LockKeyhole } from "lucide-react";
import { useId, useState } from "react";
import { DenButton } from "../../../_components/ui/button";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import { DenSwitch } from "../../../_components/ui/switch";
import { orgFeatureEnabled, permissionLockReason } from "../../../_lib/den-org";
import { ItemSection } from "../../_components/item-list";
import { SavedUndoLine, SettingRow } from "../../_components/scoped-setting";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { hairline, secondaryText } from "./computer-parts";
import { useOrganizationComputerRules, useSaveComputerRules } from "./computer-rules-data";
import { onOff } from "./inventory-format";
import { RemoteAccessSetting } from "./remote-access-setting";

const RUN_CODE_LABEL = "Agents on other computers can run code on members' computers";
const NATIVE_TERMINALS_LABEL = "Allow native terminals";
const SANDBOX_REASON = "Folder sharing always uses the sandbox on personal computers.";

type RuleProps = {
  canEdit: boolean;
  query: ReturnType<typeof useOrganizationComputerRules>;
  save: ReturnType<typeof useSaveComputerRules>;
};

function LockedRuleIcon() {
  return <LockKeyhole size={16} strokeWidth={1.5} aria-hidden="true" className={`shrink-0 ${secondaryText}`} />;
}

function RunCodeRule({ canEdit, query, save, focused }: RuleProps & { focused: boolean }) {
  const codeLabel = focused ? "Allow remote agents to run code" : RUN_CODE_LABEL;
  const [saved, setSaved] = useState<{ previous: boolean | null; current: boolean } | null>(null);
  const labelId = useId();
  const lockId = `${labelId}-lock`;
  const stateId = `${labelId}-state`;
  const permissionReason = canEdit ? null : permissionLockReason("organization.update");
  const data = query.data;
  const current = data?.rules.runCode;
  const shown = save.isPending ? save.variables?.runCode ?? current : current;
  const followsTasks = data?.runCodeChosen === false;
  const choice = followsTasks ? null : current;
  const undo = canEdit && saved && choice === saved.current ? () => void change(saved.previous, true) : undefined;

  async function change(next: boolean | null, undoing: boolean) {
    if (!canEdit || choice === undefined || choice === next || save.isPending) return;
    try {
      const updated = await save.mutateAsync({ runCode: next });
      setSaved(undoing ? null : { previous: choice, current: updated.rules.runCode });
    } catch {
      return;
    }
  }

  return <div className={`border-b ${hairline}`} aria-busy={save.isPending || query.isPending}>
    <SettingRow flush label={codeLabel} labelId={labelId} aside={permissionReason ? <LockedRuleIcon /> : undefined}
      stateLine={permissionReason || followsTasks || focused ? <>
        {permissionReason ? <span className="block" id={lockId}>{permissionReason}</span> : null}
        {focused ? <span className="block" id={stateId}>{followsTasks ? "Matches remote task access until you set it separately." : "Applies to code sent from another device, not code run locally."}</span>
          : followsTasks ? <span className="block" id={stateId}>This follows the tasks setting until you choose On or Off here.</span> : null}
      </> : undefined}>
      {shown === undefined ? query.isError ? <DenButton variant="secondary" size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>Try again</DenButton>
        : <DenSkeleton className="h-5 w-16" /> : <>
        {focused ? null : <span className={`text-xs ${secondaryText}`}>{onOff(shown)}</span>}
        <DenSwitch size="sm" aria-label={codeLabel} aria-describedby={permissionReason ? lockId : focused || followsTasks ? stateId : undefined}
          checked={shown} disabled={!canEdit || save.isPending} onChange={(next) => void change(next, false)} testId="computer-rules-run-code" />
      </>}
    </SettingRow>
    {query.error ? <div className="flex items-center justify-between gap-2 pb-2" role="alert">
      <p className={`text-xs ${secondaryText}`}>{query.error.message}{data ? " Showing the last known rule." : ""}</p>
      {data ? <DenButton variant="secondary" size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>Try again</DenButton> : null}
    </div> : null}
    {save.error && save.variables?.runCode !== undefined ? <p role="alert" className="pb-2 text-xs text-[var(--ow-danger)]">{save.error.message}</p> : null}
    {saved && choice === saved.current ? <SavedUndoLine message="Saved." pending={save.isPending} onUndo={undo} /> : null}
  </div>;
}

function NativeTerminalRule({ canEdit, query, save }: RuleProps) {
  const labelId = useId();
  const detailsId = `${labelId}-details`;
  const current = query.data ? query.data.rules.nativeTerminals === true : undefined;
  const blocked = query.data?.rules.runCode === false;
  const permissionReason = canEdit ? null : permissionLockReason("organization.update");
  const editable = canEdit && !query.isError;
  const [saved, setSaved] = useState<boolean | null>(null);

  async function change(next: boolean, undoing = false) {
    if (!editable || current === undefined || current === next || save.isPending) return;
    try {
      const updated = await save.mutateAsync({ nativeTerminals: next });
      setSaved(undoing ? null : updated.rules.nativeTerminals === true);
    } catch {
      return;
    }
  }

  return <div className={`border-b ${hairline}`} aria-busy={save.isPending || query.isPending}>
    <SettingRow flush label={NATIVE_TERMINALS_LABEL} labelId={labelId} aside={permissionReason ? <LockedRuleIcon /> : undefined}
      stateLine={<span id={detailsId}>
        {permissionReason ? <span className="block">{permissionReason}</span> : null}
        Members start sharing on their own computer. A terminal viewer needs a private access code. Members can also authorize one of their other computers to run approved chat commands. Both run outside the sandbox with the member&apos;s local permissions.
        {blocked ? <span className="block">Terminal access is blocked while the remote code rule is off.</span> : null}
      </span>}>
      {current === undefined ? query.isError ? <span className={`text-xs ${secondaryText}`}>Unavailable</span> : <DenSkeleton className="h-5 w-16" /> : (
        <DenSwitch size="sm" aria-label={NATIVE_TERMINALS_LABEL} aria-describedby={detailsId}
          checked={current} disabled={!editable || save.isPending} onChange={(next) => void change(next)} testId="computer-rules-native-terminals" />
      )}
    </SettingRow>
    {save.error && save.variables?.nativeTerminals !== undefined ? <p role="alert" className="pb-2 text-xs text-[var(--ow-danger)]">{save.error.message}</p> : null}
    {saved === current ? <SavedUndoLine
      message={saved ? blocked ? "Saved. Terminal access still requires remote code." : "Saved. Members can now choose to share a terminal." : "Saved. Native terminals are off."}
      pending={save.isPending} onUndo={editable ? () => void change(!saved, true) : undefined} /> : null}
  </div>;
}

function scrollToComputersAnchor(node: HTMLDivElement | null) {
  if (!node || dashboardLocation().hash !== "#computers") return;
  requestAnimationFrame(() => {
    if (node.isConnected && dashboardLocation().hash === "#computers") node.scrollIntoView({ block: "start" });
  });
}

export function ComputerRulesSection({ orgId, canEdit, focused = false }: { orgId: string; canEdit: boolean; focused?: boolean }) {
  const { orgContext } = useOrgDashboard();
  const showNativeTerminals = orgContext?.organization.id === orgId &&
    orgFeatureEnabled(orgContext, "computers") && orgFeatureEnabled(orgContext, "computerTerminals");
  const query = useOrganizationComputerRules(orgId);
  const save = useSaveComputerRules(orgId);
  const ruleProps = { canEdit, query, save };
  const sandboxId = useId();
  return <div ref={focused ? undefined : scrollToComputersAnchor} id="computers" tabIndex={-1} data-testid="computer-rules" className={focused ? "scroll-mt-44" : "mt-6 scroll-mt-6"}>
    <ItemSection variant="rule" title={focused ? "Remote access" : "Computers"}>
      <RemoteAccessSetting orgId={orgId} hideSectionHeading focused={focused} />
      <RunCodeRule {...ruleProps} focused={focused} />
      {showNativeTerminals ? <NativeTerminalRule {...ruleProps} /> : null}
      {focused ? <p className={`flex items-center gap-2 pt-3 text-xs ${secondaryText}`}><LockedRuleIcon />{showNativeTerminals ? SANDBOX_REASON : "Remote tasks on personal computers always run in a sandbox."}</p> : <div className={`border-b ${hairline}`}>
        <SettingRow flush label={showNativeTerminals ? "Sandbox for shared folders on personal computers" : "Work arriving on personal computers runs in the sandbox"}
          labelId={sandboxId} stateLine={showNativeTerminals ? undefined : SANDBOX_REASON}>
          <span className={`text-xs ${secondaryText}`}>Required</span><LockedRuleIcon />
        </SettingRow>
      </div>}
    </ItemSection>
  </div>;
}
