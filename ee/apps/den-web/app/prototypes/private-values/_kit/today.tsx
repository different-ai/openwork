"use client";

import {
  agentPermissionDefinitions,
  type AgentPermissionDefinition,
  type AgentPermissionSetting,
  type AgentPermissionSettings,
} from "@openwork/types/den/agent-permissions";
import { useState } from "react";

import { PermissionRow } from "../../../(den)/dashboard/_components/agent-permissions-editor";
import { agentPermissionBlockedBy } from "../../../(den)/dashboard/_components/agent-permissions-presentation";
import { ItemPanel } from "../../../(den)/dashboard/_components/item-list";
import { ReadOnlyNotice } from "../../../(den)/dashboard/_components/scoped-setting";
import { teamScopeOf } from "../../../(den)/dashboard/_components/team-scope";
import { Stage } from "./case-layout";
import type { TodayRowsProps } from "./contracts";

const definitions = agentPermissionDefinitions.filter((definition) => definition.section === "privateValues");
const everyoneSettings: AgentPermissionSettings = {
  privateValueFills: { block: ["legacy.example.com"] },
};
const engineeringSettings: AgentPermissionSettings = {
  privateValueFills: { decision: "ask" },
};

function withSetting(settings: AgentPermissionSettings, key: AgentPermissionDefinition["key"], setting: AgentPermissionSetting | null): AgentPermissionSettings {
  const next = { ...settings };
  if (setting && (setting.decision || setting.allow?.length || setting.block?.length)) next[key] = setting;
  else delete next[key];
  return next;
}

export function TodayRows({ team = null, editable = true }: TodayRowsProps) {
  return <ScopedTodayRows key={team === null ? "everyone" : `team:${team}`} team={team} editable={editable} />;
}

function ScopedTodayRows({ team, editable, initialSettings }: {
  team: string | null;
  editable: boolean;
  initialSettings?: AgentPermissionSettings;
}) {
  const [settings, setSettings] = useState<AgentPermissionSettings>(() => initialSettings ?? (team === null ? everyoneSettings : {}));
  const scope = teamScopeOf(team === null ? null : { id: team, name: team });
  const everyone = team === null ? settings : everyoneSettings;

  return (
    <div className="min-w-0" data-testid="prototype-today-rows">
      <ItemPanel className="!py-0">
        <div className="pb-1">
          <h3 className="pb-1 pt-3 text-[12px] font-medium text-[var(--dls-text-secondary)]">Private values</h3>
          {definitions.map((definition) => (
            <PermissionRow
              key={definition.key}
              definition={definition}
              team={team}
              scope={scope}
              setting={settings[definition.key]}
              everyoneSetting={everyone[definition.key]}
              editable={editable}
              blockedBy={agentPermissionBlockedBy(definition.key, settings, team === null ? null : everyone)}
              onChange={(setting) => setSettings((current) => withSetting(current, definition.key, setting))}
            />
          ))}
        </div>
      </ItemPanel>
    </div>
  );
}

export function Preview() {
  return (
    <div className="flex flex-col gap-6">
      <Stage label="Everyone"><TodayRows /></Stage>
      <Stage label="Engineering"><ScopedTodayRows team="Engineering" editable initialSettings={engineeringSettings} /></Stage>
      <Stage label="Read-only">
        <ReadOnlyNotice permission="agent_permissions.manage" />
        <TodayRows editable={false} />
      </Stage>
    </div>
  );
}
