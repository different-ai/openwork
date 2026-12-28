import { useState } from "react";
import type { TextComposerProps } from "@/react-app/kernel/text-composer-slot";
import { ComposerPlusMenu } from "./composer-plus-menu";

const SECTIONS = ["skills", "connectors"] as const;

export function TextComposerTools({ tools, disabled, insert, returnFocus, onAttach }: {
  onAttach?: () => void;
  tools: NonNullable<TextComposerProps["tools"]>;
  disabled: boolean;
  insert: (text: string) => void;
  returnFocus: () => HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  return <ComposerPlusMenu
    disabled={disabled}
    open={open && !disabled}
    onOpenChange={(next) => { if (!disabled) setOpen(next); }}
    loading={tools.loading}
    sections={SECTIONS}
    skills={tools.skills.map(skill => ({ name: skill.title, description: skill.description, path: skill.title }))}
    connectors={tools.connections.map(connection => ({
      key: connection.name, name: connection.name, connecting: false, signIn: null, note: connection.lockedByOrganization ? "Blocked by your organization" : connection.blocked ? "Manage access" : null,
    }))}
    plugins={[]}
    agents={[]}
    commands={[]}
    files={[]}
    attachmentsEnabled={Boolean(onAttach)}
    hideAttachments={!onAttach}
    attachmentsDisabledReason={onAttach ? null : "Attachments aren’t available here."}
    onAttach={() => onAttach?.()}
    onPick={item => {
      if (item.kind === "skill") {
        if (!tools.skills.find(skill => skill.title === item.skill.name)?.granted) tools.onManage("skills");
        else insert(`Use the “${item.skill.name}” skill. `);
      }
      if (item.kind === "connector") {
        if (item.connector.note) tools.onManage("connectors");
        else insert(`Use ${item.connector.name}. `);
      }
    }}
    onConnect={() => {}}
    onManage={section => { if (section === "skills" || section === "connectors") tools.onManage(section); }}
    returnFocus={returnFocus}
  />;
}
