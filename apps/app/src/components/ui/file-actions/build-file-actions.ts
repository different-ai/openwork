import type { MenuAction } from "@/components/ui/action-menu-model";
import { canPreviewInPanel } from "./can-preview-in-panel";
import type { FileActionDescriptor, FileActionDisabledReason, FileActionId, FileActionIntent, FileActionLabelKey, FileActionOs, FileActionRuntime, FileActionSurface, FileActionTarget, FileEditorSaveState } from "./types";

type ActionItem = Extract<FileActionDescriptor, { type: "item" }>;

function item(id: FileActionId, label: FileActionLabelKey, disabledReason?: FileActionDisabledReason): ActionItem {
  return { type: "item", id, label, ...(disabledReason ? { disabledReason } : {}) };
}

export function revealFileLabel(os: FileActionOs): FileActionLabelKey {
  if (os === "macos") return "file_actions.reveal_finder";
  if (os === "windows") return "file_actions.reveal_explorer";
  return "file_actions.reveal_file_manager";
}

export function persistedFileActionDisabled(state?: FileEditorSaveState): FileActionDisabledReason | undefined {
  if (state?.status === "save-failed") return "file_actions.save_failed";
  if (state?.editor === "spreadsheet" && state.status !== "clean") return "file_actions.save_changes_first";
  return undefined;
}

export function isUnservableOutsideWorkspaceFile(target: Extract<FileActionTarget, { kind: "reference" | "scoped-file" }>): boolean {
  return target.native?.access === "reveal" && (target.kind !== "scoped-file" || target.verification !== "verified-present");
}

export function buildFileActions({ target, runtime, surface, editorState }: {
  target: FileActionTarget;
  runtime: FileActionRuntime;
  surface: FileActionSurface;
  editorState?: FileEditorSaveState;
}): FileActionDescriptor[] {
  switch (target.kind) {
    case "unsupported": return [];
    case "inline-download": return [item("save-or-download", "file_actions.download")];
    case "url": return [item("open-in-browser", "file_actions.open_in_browser"), { type: "separator", before: "reference" }, item("copy-link", "file_actions.copy_link")];
  }

  const view: ActionItem[] = [];
  const obtain: ActionItem[] = [];
  const local = runtime.desktop && runtime.origin === "local";
  const native = local ? target.native : undefined;
  const unservable = local && isUnservableOutsideWorkspaceFile(target);
  const missing = target.verification === "verified-missing" ? "file_actions.file_not_found" : undefined;
  const persistedDisabled = missing ?? persistedFileActionDisabled(editorState);
  const path = target.kind === "scoped-file" ? target.path : target.reference;
  if (runtime.workspaceAvailable && surface !== "artifact-header" && !unservable && canPreviewInPanel({ preview: target.preview, path }, runtime.officeVisualReview)) {
    view.push(item("open-in-panel", "file_actions.open_in_panel", missing));
  }
  if (native?.access === "open" && runtime.os && target.verification === "verified-present") {
    view.push(item("open-default", "file_actions.open_default", persistedDisabled));
    if (runtime.os === "macos" || runtime.os === "linux") {
      view.push({ ...item("open-with", "file_actions.open_with", persistedDisabled), nativePath: native.path });
    }
  }
  if (runtime.os && native && (native.access === "reveal" || target.verification === "verified-present")) {
    obtain.push(item("reveal", revealFileLabel(runtime.os), missing));
  }
  if (runtime.workspaceAvailable && !unservable) {
    obtain.push(item("save-or-download", local ? "file_actions.save_copy" : "file_actions.download", persistedDisabled));
  }

  const relative = runtime.origin === "remote" && target.kind === "scoped-file" && target.scope === "conversation" && target.verification === "verified-present";
  const copy: ActionItem = relative
    ? { ...item("copy-path", "file_actions.copy_relative_path"), hint: "file_actions.relative_to_chat_folder" }
    : item("copy-path", "file_actions.copy_path");
  const actions: FileActionDescriptor[] = [...view];
  if (obtain.length) {
    if (view.length) actions.push({ type: "separator", before: "obtain" });
    actions.push(...obtain);
  }
  if (actions.length) actions.push({ type: "separator", before: "reference" });
  return [...actions, copy];
}

const intents = {
  "open-in-panel": "preview",
  "open-default": "default",
  reveal: "reveal",
  "save-or-download": "save-or-download",
  "copy-path": "copy-path",
  "open-in-browser": "open-url",
  "copy-link": "copy-link",
} satisfies Record<Exclude<FileActionId, "open-with">, FileActionIntent["kind"]>;

export function fileActionIntent(id: Exclude<FileActionId, "open-with">): FileActionIntent {
  return { kind: intents[id] };
}

export function toMenuActions(actions: readonly FileActionDescriptor[], translate: (key: FileActionLabelKey) => string, execute: (intent: FileActionIntent) => Promise<boolean>): MenuAction[] {
  return actions.flatMap<MenuAction>((action) => {
    if (action.type === "separator") return [{ type: "separator" }];
    const { id, label, disabledReason, hint } = action;
    if (id === "open-with") return [];
    return [{
      type: "item", id, label: hint ? `${translate(label)} (${translate(hint)})` : translate(label), disabled: Boolean(disabledReason),
      disabledReason: disabledReason ? translate(disabledReason) : undefined,
      onSelect: async () => { await execute(fileActionIntent(id)); },
    }];
  });
}
