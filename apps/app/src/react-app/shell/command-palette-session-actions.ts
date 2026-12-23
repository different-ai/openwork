import { dispatchMenuAction, type MenuAction } from "@/components/ui/action-menu-model";
import type { PaletteItem } from "./command-palette-search";
import { t } from "@/i18n";

const SESSION_ACTION_IDS: Record<string, string> = {
  "add-to-group": "session.group.add",
  pin: "session.pin.toggle", rename: "session.rename",
  archive: "session.archive", delete: "session.delete",
};
const SESSION_ACTION_KEYWORDS: Record<string, string[]> = {
  "add-to-group": ["group", "organize", "collect"],
  pin: ["pin", "unpin", "favorite", "star", "keep on top", "sidebar"],
  rename: ["rename", "title", "name", "edit title"],
  archive: ["archive", "restore", "unarchive", "done", "finished", "clear", "tidy", "sidebar"],
  delete: ["delete", "remove"],
};

export function sessionMenuActionsToPalette(actions: readonly MenuAction[], title: string, onClose: () => void): PaletteItem[] {
  return actions.flatMap((action): PaletteItem[] => {
    if (action.type !== "item" || !SESSION_ACTION_IDS[action.id]) return [];
    return [{
      id: SESSION_ACTION_IDS[action.id], title: action.label,
      detail: [title, action.disabledReason].filter(Boolean).join(" — "),
      meta: t("common.session"), group: "actions", disabled: action.disabled,
      keywords: SESSION_ACTION_KEYWORDS[action.id],
      action: () => {
        if (action.disabled) return;
        onClose();
        void dispatchMenuAction(actions, action.id);
      },
    }];
  });
}

export function sessionGroupActionsToPalette(actions: readonly MenuAction[], onClose: () => void): PaletteItem[] {
  return actions.flatMap((action): PaletteItem[] => action.type !== "item" ? [] : [{
    id: action.id === "ungroup" ? "group:none" : action.id === "new-group" ? "group:new" : action.id,
    title: action.label, disabled: action.disabled,
    meta: action.disabled ? t("share_skill_destination.current_badge") : undefined,
    searchText: `${t("shell.group_search_prefix")} ${action.label}`,
    action: () => {
      if (action.disabled) return;
      onClose();
      void dispatchMenuAction(actions, action.id);
    },
  }]);
}
