import { useState } from "react";
import type { TextComposerProps } from "@/react-app/kernel/text-composer-slot";
import { ComposerPlusMenu } from "./composer-plus-menu";
import { t } from "@/i18n";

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
      key: connection.name, name: connection.name, connecting: false, signIn: null, note: connection.lockedByOrganization ? t("common.blocked_by_your_organization") : connection.blocked ? t("session.manage_access") : null,
    }))}
    plugins={[]}
    agents={[]}
    commands={[]}
    files={[]}
    attachmentsEnabled={Boolean(onAttach)}
    attachmentsDisabledReason={onAttach ? null : t("session.attachments_arent_available_here")}
    onAttach={() => onAttach?.()}
    onPick={item => {
      if (item.kind === "skill") {
        if (!tools.skills.find(skill => skill.title === item.skill.name)?.granted) tools.onManage("skills");
        else insert(`${t("session.use_the_skill", { name: item.skill.name })} `);
      }
      if (item.kind === "connector") {
        if (item.connector.note) tools.onManage("connectors");
        else insert(`${t("session.use_3", { name: item.connector.name })} `);
      }
    }}
    onConnect={() => {}}
    onManage={section => { if (section === "skills" || section === "connectors") tools.onManage(section); }}
    returnFocus={returnFocus}
  />;
}
