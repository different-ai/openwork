import { toast } from "sonner";
import { featureAnalytics } from "@/app/lib/analytics";
import { getCachedDesktopHomeDir, getDesktopApplicationsForFile, openDesktopUrl, openDesktopWithApp, openDesktopWorkspaceFile, resolveDesktopChatFilePath } from "@/app/lib/desktop";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { isMacPlatform, isWindowsPlatform } from "@/app/utils";
import { isUnservableOutsideWorkspaceFile, persistedFileActionDisabled } from "@/components/ui/file-actions/build-file-actions";
import { canPreviewInPanel } from "@/components/ui/file-actions/can-preview-in-panel";
import type { FileActionController, FileActionIntent, FileActionOs, FileActionRuntime, FileActionTarget } from "@/components/ui/file-actions/types";
import { t } from "@/i18n";
import type { OpenTargetFileActionController } from "@/lib/target-provider";
import type { OpenTarget } from "../open-target";
import { fileOriginForRuntime, nativeFileActionForAbsolutePath, openTargetFromLocalPath, planFileOpen, resolveCollectibleOpenTarget } from "../resolve-open-target";
import { copyFilePath } from "./copy-file-path";
import { getFileEditorState, useFileEditorState, type FileEditorIdentity } from "./file-editor-state";
import { isFileActionUrl, normalizeAttachmentFileActionTarget, normalizeFileActionTarget, normalizeWorkspaceTreeFileActionTarget } from "./normalize-file-action-target";

type FileTarget = Extract<FileActionTarget, { kind: "reference" | "scoped-file" }>;
type FileActionError = { title: string; description?: string; action?: { label: string; onClick: () => void } };

type FileActionBinding = {
  officeVisualReview?: boolean;
  runtimeKey: string;
  desktop: boolean;
  os?: FileActionOs;
  sandboxBackend?: string | null;
  client?: Pick<OpenworkServerClient, "baseUrl" | "resolveArtifacts" | "downloadWorkspaceFile"> | null;
  workspaceId?: string | null;
  workspaceRoot?: string;
  sessionId?: string;
  sessionTargets?: OpenTarget[];
  onPreview?: (target: OpenTarget, sessionId?: string) => void | Promise<void>;
  copyText?: (text: string) => Promise<void>;
  onError?: (error: FileActionError) => void;
};

function startDownload(url: string, name: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  featureAnalytics.fileDownloaded();
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  try {
    startDownload(url, name);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function downloadWorkspaceArtifact(client: Pick<OpenworkServerClient, "downloadWorkspaceFile">, workspaceId: string, target: Pick<OpenTarget, "value" | "fileScope">, name: string, sessionId?: string) {
  const result = await client.downloadWorkspaceFile(workspaceId, target.value, { sessionId, fileScope: target.fileScope });
  downloadBlob(new Blob([result.data], { type: result.contentType ?? "application/octet-stream" }), name);
}

async function flushEditorBeforePersistedAction(identity: FileEditorIdentity) {
  const state = getFileEditorState(identity);
  const blocked = persistedFileActionDisabled(state);
  if (blocked) throw new Error(t(blocked));
  if (state?.editor === "text" && (state.status === "dirty" || state.status === "saving")) {
    const saved = await state.flushSave().catch(() => false);
    if (!saved) throw new Error(t("file_actions.save_failed"));
  }
}

export function bindArtifactHeaderController(controller: FileActionController, client: Pick<OpenworkServerClient, "downloadWorkspaceFile">, target: OpenTarget, editorIdentity: FileEditorIdentity, sessionId: string): FileActionController {
  return {
    ...controller,
    async execute(actionTarget, intent) {
      if (intent.kind !== "save-or-download" || target.kind !== "file") return controller.execute(actionTarget, intent);
      if (actionTarget.kind !== "reference" && actionTarget.kind !== "scoped-file") return false;
      try {
        if (actionTarget.verification === "verified-missing") throw new Error(t("file_actions.file_not_found"));
        if (controller.runtime.origin === "local" && isUnservableOutsideWorkspaceFile(actionTarget)) throw new Error(t("file_actions.action_failed"));
        await flushEditorBeforePersistedAction(editorIdentity);
        await downloadWorkspaceArtifact(client, editorIdentity.workspaceId, target, target.name, sessionId);
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("file_actions.action_failed"));
        return false;
      }
    },
  };
}

async function downloadInline(target: Extract<FileActionTarget, { kind: "inline-download" }>) {
  if (/^data:/i.test(target.url)) {
    startDownload(target.url, target.name);
    return;
  }
  try {
    if (!/^blob:/i.test(target.url)) throw new Error();
    const response = await fetch(target.url);
    if (!response.ok) throw new Error();
    downloadBlob(await response.blob(), target.name);
  } catch {
    throw new Error(t("file_actions.attachment_unavailable"));
  }
}

function openTargetForFileAction(target: FileTarget): OpenTarget | null {
  if (target.kind === "reference") {
    const parsed = openTargetFromLocalPath(target.reference);
    return parsed ? { ...parsed, name: target.name, verification: target.verification, pathHints: target.pathHints } : null;
  }
  return {
    id: `file:${target.scope === "conversation" ? "conversation:" : ""}${target.path.toLowerCase()}`,
    kind: "file", value: target.path, fileScope: target.scope, resolvedPath: target.native?.path,
    name: target.name, preview: target.preview, verification: target.verification,
    exists: target.verification === "verified-present" ? true : undefined, confidence: 100, reason: "file action",
  };
}

export function fileActionRuntimeKey(client: Pick<OpenworkServerClient, "baseUrl"> | null, workspaceRoot: string) {
  return JSON.stringify([client?.baseUrl, workspaceRoot]);
}

export function fileActionDesktopOs(): FileActionOs {
  return isMacPlatform() ? "macos" : isWindowsPlatform() ? "windows" : "linux";
}

export function createFileActionController(binding: FileActionBinding): OpenTargetFileActionController {
  const { client, workspaceId, workspaceRoot, onPreview } = binding;
  const origin = fileOriginForRuntime({ desktop: binding.desktop, serverUrl: client?.baseUrl, sandboxBackend: binding.sandboxBackend });
  const runtime: FileActionRuntime = {
    officeVisualReview: binding.officeVisualReview,
    runtimeKey: binding.runtimeKey, desktop: binding.desktop, origin, os: binding.os, workspaceAvailable: Boolean(client && workspaceId),
  };
  const local = binding.desktop && origin === "local";
  const supportsOpenWith = local && (binding.os === "macos" || binding.os === "linux");
  const copyText = binding.copyText ?? ((text: string) => navigator.clipboard.writeText(text));
  const report = binding.onError ?? (({ title, description, action }: FileActionError) => toast.error(title, { description, action }));
  const pathContext = { origin, workspaceRoot };
  const normalizeTarget = (target: OpenTarget, reference?: string, sourceSessionId = binding.sessionId) =>
    normalizeFileActionTarget(target, { ...pathContext, literalReference: reference, sourceSessionId });
  const resolveReference: OpenTargetFileActionController["resolveReference"] = async (target) => {
    if ((target.kind !== "reference" && target.kind !== "scoped-file") || target.verification === "verified-missing" || target.verification === "verified-present" || !client || !workspaceId) return target;
    const candidate = openTargetForFileAction(target);
    if (!candidate) return target;
    const sessionId = target.sourceSessionId ?? binding.sessionId;
    const plan = await planFileOpen(candidate, {
      ...pathContext, canOpenLocally: local,
      homeDir: local ? await getCachedDesktopHomeDir() : undefined,
      sessionTargets: binding.sessionTargets,
      findOnComputer: local ? resolveDesktopChatFilePath : undefined,
      findInWorkspace: (lookup, options) => resolveCollectibleOpenTarget(client, workspaceId, lookup, sessionId, options),
    });
    if (plan.kind === "workspace") return normalizeTarget(plan.target, target.reference, sessionId);
    if (plan.kind === "native" && plan.action === "reveal") return { ...target, native: { path: plan.path, access: "reveal" } };
    return target;
  };
  const getEditorState: OpenTargetFileActionController["getEditorState"] = (target) =>
    target.kind === "scoped-file" && workspaceId ? getFileEditorState({
      runtimeKey: runtime.runtimeKey, workspaceId, path: target.path, scope: target.scope,
      conversationSessionId: target.sourceSessionId ?? binding.sessionId,
    }) : undefined;

  const loadCompatibleApps: FileActionController["loadCompatibleApps"] = async (nativePath) => {
    if (!supportsOpenWith || nativeFileActionForAbsolutePath(workspaceRoot, nativePath)?.action !== "open") return [];
    return getDesktopApplicationsForFile(nativePath);
  };

  const flushPersistedAction = async (target: FileTarget, sessionId?: string) => {
    if (target.kind !== "scoped-file" || !workspaceId) return;
    await flushEditorBeforePersistedAction({ runtimeKey: runtime.runtimeKey, workspaceId, path: target.path, scope: target.scope, conversationSessionId: sessionId });
  };

  const execute: FileActionController["execute"] = async (target, intent) => {
    try {
      if (target.kind === "url" && isFileActionUrl(target.url)) {
        if (intent.kind === "open-url") {
          if (binding.desktop) await openDesktopUrl(target.url);
          else window.open(target.url, "_blank", "noopener,noreferrer");
          return true;
        }
        if (intent.kind === "copy-link") { await copyText(target.url); return true; }
      }
      if (target.kind === "inline-download" && intent.kind === "save-or-download") {
        await downloadInline(target);
        return true;
      }
      if (target.kind !== "reference" && target.kind !== "scoped-file") return false;
      if (intent.kind === "copy-path") {
        await copyText(copyFilePath(target, pathContext).text);
        return true;
      }
      if (target.verification === "verified-missing") throw new Error(t("file_actions.file_not_found"));
      const sessionId = target.sourceSessionId ?? binding.sessionId;

      if (intent.kind === "preview" || intent.kind === "save-or-download") {
        if (!client || !workspaceId || (local && isUnservableOutsideWorkspaceFile(target))) throw new Error(t("file_actions.action_failed"));
        if (target.kind === "scoped-file" && target.scope === "conversation" && !sessionId) throw new Error(t("file_actions.verify_failed"));
        const candidate = openTargetForFileAction(target);
        if (!candidate) throw new Error(t("file_actions.file_not_found"));
        const plan = await planFileOpen(candidate, {
          origin, workspaceRoot, canOpenLocally: local,
          intent: intent.kind === "preview" ? "preview" : "workspace",
          officeVisualReview: runtime.officeVisualReview,
          homeDir: local && target.kind === "reference" ? await getCachedDesktopHomeDir() : undefined,
          sessionTargets: binding.sessionTargets,
          findOnComputer: local ? resolveDesktopChatFilePath : undefined,
          findInWorkspace: target.kind === "scoped-file" && target.verification === "verified-present" ? undefined
            : (lookup, options) => resolveCollectibleOpenTarget(client, workspaceId, lookup, sessionId, options),
        });
        if (plan.kind === "unavailable") throw new Error(plan.message);
        if (plan.kind !== "workspace") throw new Error(t("file_actions.action_failed"));
        const file = plan.target;
        if (intent.kind === "preview") {
          if (!onPreview || !canPreviewInPanel({ preview: file.preview, path: file.value }, runtime.officeVisualReview)) throw new Error(t("file_actions.action_failed"));
          await onPreview(file, sessionId);
        } else {
          await flushPersistedAction({ ...target, kind: "scoped-file", path: file.value, scope: file.fileScope ?? "workspace" }, sessionId);
          await downloadWorkspaceArtifact(client, workspaceId, file, target.name, sessionId);
        }
        return true;
      }

      if (intent.kind === "with-app") {
        if (!supportsOpenWith || !workspaceRoot || target.verification !== "verified-present" || target.native?.access !== "open"
          || target.native.path !== intent.nativePath || nativeFileActionForAbsolutePath(workspaceRoot, intent.nativePath)?.action !== "open") {
          throw new Error(t("file_actions.action_failed"));
        }
        await flushPersistedAction(target, sessionId);
        await openDesktopWithApp(intent.nativePath, intent.app.appPath, workspaceRoot);
        return true;
      }
      if (!local || !binding.os || !workspaceRoot || !target.native) return false;
      const { path, access } = target.native;
      const reveal = intent.kind === "reveal" && (access === "reveal" || target.verification === "verified-present");
      const openDefault = intent.kind === "default" && access === "open" && target.verification === "verified-present";
      if (reveal || openDefault) {
        if (openDefault) await flushPersistedAction(target, sessionId);
        const canonical = await resolveDesktopChatFilePath(path);
        if (!canonical) throw new Error(t("file_actions.file_not_found"));
        if (openDefault) {
          if (nativeFileActionForAbsolutePath(workspaceRoot, canonical)?.action !== "open") {
            const canonicalRoot = await resolveDesktopChatFilePath(workspaceRoot);
            if (!canonicalRoot || nativeFileActionForAbsolutePath(canonicalRoot, canonical)?.action !== "open") throw new Error(t("file_actions.action_failed"));
          }
        }
        const result = await openDesktopWorkspaceFile(workspaceRoot, path, { reveal });
        if (result === "unavailable") throw new Error(t("file_actions.file_not_found"));
        if (openDefault && result === "revealed") {
          toast.info(t("file_actions.revealed_outside_workspace"));
          return true;
        }
        if (result !== (reveal ? "revealed" : "opened")) throw new Error(t("file_actions.action_failed"));
        return true;
      }
      return false;
    } catch (error) {
      reportFileActionError(target, intent, error, report, (file) => copyText(copyFilePath(file, pathContext).text));
      return false;
    }
  };

  return {
    runtime, loadCompatibleApps, copyText, execute, normalizeTarget, resolveReference, getEditorState,
    normalizeWorkspaceTreeEntry: (entry) => normalizeWorkspaceTreeFileActionTarget(entry, pathContext),
    normalizeAttachment: (part) => normalizeAttachmentFileActionTarget(part, { ...pathContext, sourceSessionId: binding.sessionId }),
    subscribeEditorState: useFileEditorState.subscribe,
  };
}

function reportFileActionError(target: FileActionTarget, intent: FileActionIntent, error: unknown, report: (error: FileActionError) => void, copy: (target: FileTarget) => Promise<void>) {
  const message = error instanceof Error ? error.message : String(error);
  if (intent.kind === "with-app" && (target.kind === "reference" || target.kind === "scoped-file")) {
    report({
      title: t("file_actions.named_app_failed", { file: target.name, app: intent.app.name }),
      description: message,
      action: { label: t("file_actions.copy_path"), onClick: () => {
        void copy(target).catch(() => report({ title: t("file_actions.action_failed") }));
      } },
    });
    return;
  }
  report({ title: message || t("file_actions.action_failed") });
}
