export type FileActionPreview = "browser" | "markdown" | "code" | "sheet" | "slides" | "document" | "image" | "pdf" | "html" | "text" | "external";
export type FileActionOs = "macos" | "windows" | "linux";
export type FileActionSurface = "markdown" | "artifact-header" | "viewer-tree" | "working-folder-tree" | "session-file-row" | "workspace-file-row" | "attachment" | "readonly-transcript";
export type FileVerification = "verified-present" | "verified-missing" | "unverified" | "verification-error";
export type FileActionScope = "workspace" | "conversation";

export type FileActionNativeTarget = { path: string; access: "open" | "reveal" };

type FileActionFile = {
  name: string;
  preview: FileActionPreview;
  verification: FileVerification;
  native?: FileActionNativeTarget;
};

export type FileActionTarget =
  | (FileActionFile & { kind: "reference"; reference: string; pathHints?: string[]; sourceSessionId?: string })
  | (FileActionFile & { kind: "scoped-file"; path: string; scope: FileActionScope; sourceSessionId?: string; reference?: string })
  | { kind: "inline-download"; url: string; name: string }
  | { kind: "url"; url: string; name: string }
  | { kind: "unsupported"; name: string };

export type FileActionRuntime = {
  officeVisualReview?: boolean;
  runtimeKey: string;
  desktop: boolean;
  origin: "local" | "remote" | "unknown";
  os?: FileActionOs;
  workspaceAvailable: boolean;
};

export type FileActionId = "open-in-panel" | "open-default" | "open-with" | "reveal" | "save-or-download" | "copy-path" | "open-in-browser" | "copy-link";

export const FILE_ACTION_LABEL_KEYS = [
  "file_actions.open_in_panel",
  "file_actions.open_default",
  "file_actions.open_with",
  "file_actions.reveal_finder",
  "file_actions.reveal_explorer",
  "file_actions.reveal_file_manager",
  "file_actions.save_copy",
  "file_actions.download",
  "file_actions.copy_path",
  "file_actions.copy_relative_path",
  "file_actions.relative_to_chat_folder",
  "file_actions.open_in_browser",
  "file_actions.copy_link",
  "file_actions.save_failed",
  "file_actions.save_changes_first",
  "file_actions.file_not_found",
  "file_actions.preview_unavailable",
  "file_actions.revealed_outside_workspace",
  "file_actions.verify_failed",
  "file_actions.loading_apps",
  "file_actions.no_other_apps",
  "file_actions.actions_for_file",
  "file_actions.attachment_unavailable",
  "file_actions.named_app_failed",
  "file_actions.action_failed",
  "file_actions.retry_save",
] as const;

export type FileActionLabelKey = typeof FILE_ACTION_LABEL_KEYS[number];
export type FileActionDisabledReason = Extract<FileActionLabelKey, "file_actions.save_failed" | "file_actions.save_changes_first" | "file_actions.file_not_found">;
export type FileActionDescriptor =
  | { type: "separator"; before: "obtain" | "reference" }
  | { type: "item"; id: FileActionId; label: FileActionLabelKey; disabledReason?: FileActionDisabledReason; hint?: "file_actions.relative_to_chat_folder"; nativePath?: string };

export type FileActionAppOption = { name: string; appPath: string; icon: string | null };

export type FileActionIntent =
  | { kind: "preview" | "default" | "reveal" | "save-or-download" | "copy-path" | "open-url" | "copy-link" }
  | { kind: "with-app"; app: FileActionAppOption; nativePath: string };

export type AttachmentFileActionController = FileActionController & {
  normalizeAttachment: (part: { url: string; filename?: string }) => FileActionTarget;
  resolveReference: (target: FileActionTarget) => Promise<FileActionTarget>;
  getEditorState: (target: FileActionTarget) => FileEditorSaveState | undefined;
  subscribeEditorState: (listener: () => void) => () => void;
};

export type FileActionController = {
  runtime: FileActionRuntime;
  loadCompatibleApps: (nativePath: string) => Promise<readonly FileActionAppOption[]>;
  copyText: (text: string) => Promise<void>;
  execute: (target: FileActionTarget, intent: FileActionIntent) => Promise<boolean>;
};

export type FileEditorSaveState =
  | { editor: "text"; status: "dirty" | "saving"; flushSave: () => Promise<boolean> }
  | { editor: "text"; status: "clean" | "save-failed" }
  | { editor: "spreadsheet"; status: "clean" | "dirty" | "saving" | "save-failed" };
