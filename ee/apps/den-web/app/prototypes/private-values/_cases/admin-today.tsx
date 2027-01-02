"use client";

import {
  agentPermissionDefinitions,
  normalizeAgentPermissionSettings,
  type AgentPermissionSettings,
} from "@openwork/types/den/agent-permissions";
import { useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenTable, type DenTableColumn } from "../../../(den)/_components/ui/table";
import { PermissionRow, sameSettings } from "../../../(den)/dashboard/_components/agent-permissions-editor";
import { agentPermissionBlockedBy } from "../../../(den)/dashboard/_components/agent-permissions-presentation";
import { ItemPanel } from "../../../(den)/dashboard/_components/item-list";
import { teamScopeOf } from "../../../(den)/dashboard/_components/team-scope";
import { Notes, Stage } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { TodayRows } from "../_kit/today";
import { defineCase } from "../case";
import { SECRETS, sourceLabel } from "../model";

const gaps = [
  { goal: `Stop asking for dev keys from ${sourceLabel(SECRETS.freestyle)}`, support: "No" },
  { goal: "Let members approve for a chat but not forever", support: "No" },
  { goal: "Ask every time for production secrets", support: "Only for websites" },
  { goal: "Block a source entirely", support: "Yes" },
  { goal: "Let one team be looser than Everyone", support: "No" },
  { goal: "See what a member’s agent can use", support: "No" },
] as const;

const columns: DenTableColumn<(typeof gaps)[number]>[] = [
  { key: "goal", header: "What an admin wants", render: ({ goal }) => goal },
  { key: "support", header: "Supported today", width: "34%", render: ({ support }) => (
    <span className={support === "No" ? "text-[var(--dls-text-secondary)]" : "font-medium"}>{support}</span>
  ) },
];

const definitions = agentPermissionDefinitions.filter(({ section }) => section === "privateValues");
const everyone = teamScopeOf(null);
const initialSettings: AgentPermissionSettings = { privateValueFills: { block: ["legacy.example.com"] } };

function EditableTodayRows({ settings, onChange }: {
  settings: AgentPermissionSettings;
  onChange: (settings: AgentPermissionSettings) => void;
}) {
  return (
    <ItemPanel className="!py-0">
      <div className="pb-1">
        <h3 className="pb-1 pt-3 text-[12px] font-medium text-[var(--dls-text-secondary)]">Private values</h3>
        {definitions.map((definition) => {
          const { key } = definition;
          return (
            <PermissionRow key={key} definition={definition} team={null} scope={everyone} editable
              setting={settings[key]} everyoneSetting={settings[key]}
              blockedBy={agentPermissionBlockedBy(key, settings, null)}
              onChange={(setting) => {
                const next = { ...settings };
                if (setting) next[key] = setting;
                else delete next[key];
                onChange(next);
              }} />
          );
        })}
      </div>
    </ItemPanel>
  );
}

function AdminToday() {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initialSettings);
  const [saved, setSaved] = useState(initialSettings);
  const [previous, setPrevious] = useState<AgentPermissionSettings | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const dirty = !sameSettings(draft, saved);
  const changedCount = definitions.filter(({ key }) => !sameSettings(
    draft[key] ? { [key]: draft[key] } : {},
    saved[key] ? { [key]: saved[key] } : {},
  )).length;

  function save() {
    const next = normalizeAgentPermissionSettings(draft);
    setPrevious(saved);
    setSaved(next);
    setDraft(next);
  }

  function discard() {
    setDraft(saved);
    setEditorVersion((version) => version + 1);
  }

  function undo() {
    if (previous === null) return;
    setDraft(previous);
    setSaved(previous);
    setPrevious(null);
    setEditorVersion((version) => version + 1);
  }

  function replay() {
    setEditing(false);
    setDraft(initialSettings);
    setSaved(initialSettings);
    setPrevious(null);
    setEditorVersion(0);
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage label="Today in Den" hint={
        <DenButton variant={editing ? "ghost" : "secondary"} size="sm" onClick={editing ? replay : () => setEditing(true)}>
          {editing ? "Replay case" : "Edit permissions"}
        </DenButton>
      }>
        <DenFrame scope="everyone" tab="Browser" dirty={dirty}
          dirtyLabel={`${changedCount} ${changedCount === 1 ? "change" : "changes"}`}
          onSave={save} onDiscard={discard}
          saved={previous !== null ? "Saved just now" : undefined} onUndo={undo}>
          <div className="min-w-0 [&_p.truncate]:whitespace-normal">
            {editing ? <EditableTodayRows key={editorVersion} settings={draft} onChange={setDraft} /> : <TodayRows editable={false} />}
          </div>
        </DenFrame>
      </Stage>
      <Stage label="What today’s rules can express" className="max-w-3xl">
        <div className="border-t border-[var(--dls-border)]">
          <DenTable columns={columns} rows={gaps} getRowKey={({ goal }) => goal} density="compact" />
        </div>
        <blockquote className="mt-2 border-l border-[var(--dls-border)] pl-3 text-[var(--dls-text-secondary)]">
          <p>“No setting lets a value be used without the member&apos;s card.”</p>
          <cite className="mt-1 block text-xs not-italic">Current private values documentation</cite>
        </blockquote>
      </Stage>
      <Notes items={[
        "Today, admins can only tighten or block; every allowed use still asks the member.",
        "The proposal keeps granular restrictions and locks, while letting admins allow trusted sources and teams to run without asking.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-today",
  group: "Today",
  title: "Private values today",
  summary: "The five permissions an admin has today, and what they cannot express.",
  built: true,
  Component: AdminToday,
});
