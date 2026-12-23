import { toast } from "sonner";
import { getCachedDesktopHomeDir, openDesktopWithApp, openDesktopWorkspaceFile, resolveDesktopChatFilePath } from "@/app/lib/desktop";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { t } from "@/i18n";
import type { OpenTargetOptions } from "@/lib/target-provider";
import { isCollectibleArtifactTarget, isOpenableFileTarget, type OpenTarget } from "./open-target";
import { fileOriginForRuntime, nativeFileAction, planFileOpen, resolveCollectibleOpenTarget, unavailableFileMessage } from "./resolve-open-target";

type SessionFileRuntime = {
  officeVisualReview?: boolean;
  desktop: boolean;
  client: Pick<OpenworkServerClient, "baseUrl" | "resolveArtifacts"> | null;
  runtimeWorkspaceId: string | null;
  workspaceRoot: string;
  sandboxBackend?: string | null;
};

export async function openSessionFile(runtime: SessionFileRuntime, target: OpenTarget, options: OpenTargetOptions | undefined, sessionId: string | undefined, onPreview: (target: OpenTarget) => void) {
  const { client, runtimeWorkspaceId, workspaceRoot } = runtime;
  const origin = fileOriginForRuntime({ desktop: runtime.desktop, serverUrl: client?.baseUrl, sandboxBackend: runtime.sandboxBackend });
  const canOpenLocally = origin === "local";
  const appPath = options?.appPath;
  const namedApp = appPath !== undefined;
  const copyPath = (path: string) => ({
    label: t("file_actions.copy_path"),
    onClick: () => {
      void navigator.clipboard.writeText(path).catch(() => toast.info(t("session.select_the_path_in_the_message_to")));
    },
  });
  const showUnavailable = (message = unavailableFileMessage(origin)) => toast.info(message, { action: copyPath(target.value) });
  const openNative = async (path: string, action: "open" | "reveal") => {
    if (appPath !== undefined) {
      if (!canOpenLocally || action !== "open") throw new Error(unavailableFileMessage(origin));
      await openDesktopWithApp(path, appPath, workspaceRoot);
      return;
    }
    if (!canOpenLocally) { showUnavailable(); return; }
    const result = await openDesktopWorkspaceFile(workspaceRoot, path, { reveal: action === "reveal" });
    if (result === "unavailable") showUnavailable();
    else if (result === "revealed" && action !== "reveal") toast.info(t("file_actions.revealed_outside_workspace"));
  };

  try {
    if (namedApp && options?.nativePath) {
      await openNative(options.nativePath, "open");
      return;
    }
    const plan = await planFileOpen(target, {
      origin, workspaceRoot,
      homeDir: canOpenLocally ? await getCachedDesktopHomeDir() : null,
      canOpenLocally,
      reveal: options?.reveal,
      intent: namedApp ? undefined : options?.intent,
      officeVisualReview: runtime.officeVisualReview,
      sessionTargets: options?.sessionTargets,
      findOnComputer: canOpenLocally ? resolveDesktopChatFilePath : undefined,
      findInWorkspace: client && runtimeWorkspaceId
        ? (lookup, lookupOptions) => resolveCollectibleOpenTarget(client, runtimeWorkspaceId, lookup, sessionId, { search: lookupOptions?.search ?? true })
        : undefined,
    });
    if (plan.kind === "unavailable") {
      if (namedApp) throw new Error(plan.message);
      showUnavailable(plan.message);
      return;
    }
    if (plan.kind === "native") {
      if (!namedApp && options?.intent === "preview") {
        showUnavailable(t("file_actions.preview_unavailable"));
        return;
      }
      await openNative(plan.path, plan.action);
      return;
    }
    if (!namedApp && (options?.intent === "preview" || (!options?.external && isCollectibleArtifactTarget(plan.target)))) {
      onPreview(plan.target);
      return;
    }
    const file = plan.target;
    const native = canOpenLocally && isOpenableFileTarget(file) ? nativeFileAction(workspaceRoot, file.resolvedPath ?? file.value, options) : null;
    if (!native) throw new Error(unavailableFileMessage(origin));
    await openNative(native.path, native.action);
  } catch (error) {
    if (!namedApp) { showUnavailable(); return; }
    toast.error(t("file_actions.named_app_failed", { file: target.name, app: options?.appName ?? appPath }), {
      description: error instanceof Error ? error.message : String(error),
      action: copyPath(options?.nativePath ?? target.value),
    });
  }
}
