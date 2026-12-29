/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type SetStateAction } from "react";
import { Folder, Info, Plus, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { sandboxStatusQueryKey } from "@/react-app/infra/use-sandbox";

import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import type {
  OpenworkServerCapabilities,
  OpenworkServerClient,
} from "../../../../app/lib/openwork-server";
import type { SettingsWorkspaceState } from "../state/workspace-discovery";
import { pickDirectory } from "../../../../app/lib/desktop";
import {
  safeStringify,
} from "../../../../app/utils";
import { usePlatform } from "../../../kernel/platform";
import {
  authorizedFoldersReducer,
  buildAuthorizedFoldersStatus,
  initialAuthorizedFoldersState,
  normalizeAuthorizedFolderPath,
} from "./authorized-folders-panel-state";
import {
  SettingsNotice,
} from "../settings-section";
import {
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
} from "../settings-layout";

export type AuthorizedFoldersPanelProps = {
  scope?: string;
  workspaceState: SettingsWorkspaceState;
  onRetryDiscovery: () => void;
  openworkServerClient: OpenworkServerClient | null;
  openworkServerCapabilities: OpenworkServerCapabilities | null;
  runtimeWorkspaceId: string | null;
  selectedWorkspaceRoot: string;
  onConfigUpdated: () => void;
};

type AuthorizedFolderItemProps = {
  folder: string;
  workspaceRootFolder: string;
  authorizedFoldersLoading: boolean;
  authorizedFoldersSaving: boolean;
  canWriteConfig: boolean;
  onRemove: (folder: string) => Promise<void>;
};

function getFolderName(folder: string) {
  return folder.split(/[\/\\]/).filter(Boolean).pop() || folder;
}

function AuthorizedFolderItem(props: AuthorizedFolderItemProps) {
  const isWorkspaceRoot = props.folder === props.workspaceRootFolder;
  const folderName = getFolderName(props.folder);

  return (
    <li className="flex flex-row items-center justify-between gap-3 rounded-2xl border border-dls-border px-4 py-3">
      <div className="flex min-w-0 gap-3">
        <div className="min-w-0 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Folder size={16} className="shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-medium text-dls-text">{folderName}</span>
            {isWorkspaceRoot ? (
              <span className="shrink-0 rounded-full border border-dls-border bg-dls-hover px-2 py-0.5 text-xs font-medium text-muted-foreground">
                {t("context_panel.workspace_root_badge")}
              </span>
            ) : null}
          </div>
          <span className="truncate font-mono text-xs text-muted-foreground ps-6">{props.folder}</span>
        </div>
      </div>
      {!isWorkspaceRoot ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-destructive"
          onClick={() => void props.onRemove(props.folder)}
          disabled={props.authorizedFoldersLoading || props.authorizedFoldersSaving || !props.canWriteConfig}
          aria-label={t("context_panel.remove_folder", undefined, { name: folderName })}
        >
          <X size={14} />
        </Button>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={(
              <span
                className="inline-flex shrink-0 items-center text-muted-foreground mr-2"
                tabIndex={0}
              >
                <Info className="size-4" />
              </span>
            )}
          />
          <TooltipContent>{t("context_panel.always_available")}</TooltipContent>
        </Tooltip>
      )}
    </li>
  );
}

export function AuthorizedFoldersPanel(props: AuthorizedFoldersPanelProps) {
  const platform = usePlatform();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ client: OpenworkServerClient; workspaceId: string; attempt: number; success: boolean } | null>(null);
  const [serverWorkspaceRoot, setServerWorkspaceRoot] = useState("");
  const [folderState, dispatchFolderState] = useReducer(
    authorizedFoldersReducer,
    initialAuthorizedFoldersState,
  );
  const {
    folders: authorizedFolders,
    loading: authorizedFoldersLoading,
    saving: authorizedFoldersSaving,
    status: authorizedFoldersStatus,
    error: authorizedFoldersError,
  } = folderState;
  const setAuthorizedFolders = (value: SetStateAction<string[]>) => dispatchFolderState({ type: "set", key: "folders", value });
  const setAuthorizedFoldersSaving = (value: SetStateAction<boolean>) => dispatchFolderState({ type: "set", key: "saving", value });
  const setAuthorizedFoldersStatus = (value: SetStateAction<string | null>) => dispatchFolderState({ type: "set", key: "status", value });
  const setAuthorizedFoldersError = (value: SetStateAction<string | null>) => dispatchFolderState({ type: "set", key: "error", value });

  const openworkServerReady = props.workspaceState === "connected";
  const openworkServerWorkspaceReady = Boolean(props.runtimeWorkspaceId);
  const canReadConfig =
    openworkServerReady &&
    openworkServerWorkspaceReady &&
    (props.openworkServerCapabilities?.config?.read ?? false);
  const canWriteConfig =
    openworkServerReady &&
    openworkServerWorkspaceReady &&
    (props.openworkServerCapabilities?.config?.write ?? false);

  const authorizedFoldersHint = useMemo(() => {
    if (props.workspaceState === "disconnected") return t("context_panel.server_disconnected");
    if (props.workspaceState === "missing") return t("context_panel.no_server_workspace");
    if (!openworkServerWorkspaceReady) return t("context_panel.no_server_workspace");
    if (!canReadConfig) return t("context_panel.config_access_unavailable");
    if (!canWriteConfig) return t("context_panel.config_read_only");
    return null;
  }, [canReadConfig, canWriteConfig, props.workspaceState, openworkServerWorkspaceReady]);

  const canUseNativeFilePicker = platform.capabilities.nativeFilePicker;
  const canPickAuthorizedFolder =
    canUseNativeFilePicker && canWriteConfig;
  const workspaceRootFolder = serverWorkspaceRoot || props.selectedWorkspaceRoot.trim();
  const visibleAuthorizedFolders = useMemo(() => {
    const root = workspaceRootFolder;
    if (props.scope) return authorizedFolders.filter((folder) => folder !== root);
    return root ? [root, ...authorizedFolders.filter((folder) => folder !== root)] : authorizedFolders;
  }, [authorizedFolders, props.scope, workspaceRootFolder]);

  useEffect(() => {
    const openworkClient = props.openworkServerClient;
    const openworkWorkspaceId = props.runtimeWorkspaceId;

    if (!openworkClient || !openworkWorkspaceId || !canReadConfig) {
      setServerWorkspaceRoot("");
      dispatchFolderState({ type: "reset" });
      return;
    }

    let cancelled = false;
    dispatchFolderState({ type: "loadStart" });

    void (async () => {
      try {
        const response = await openworkClient.listAuthorizedFolders(openworkWorkspaceId);
        if (cancelled) return;
        setServerWorkspaceRoot(response.workspaceRoot.trim());
        setLoaded({ client: openworkClient, workspaceId: openworkWorkspaceId, attempt: loadAttempt, success: true });
        dispatchFolderState({
          type: "loadSuccess",
          folders: response.folders,
          status: buildAuthorizedFoldersStatus(response.hiddenCount),
        });
      } catch (error) {
        if (cancelled) return;
        dispatchFolderState({ type: "loadError", message: t("sandbox.folders_error") });
        setLoaded({ client: openworkClient, workspaceId: openworkWorkspaceId, attempt: loadAttempt, success: false });
      } finally {
        if (!cancelled) dispatchFolderState({ type: "loadDone" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [canReadConfig, loadAttempt, props.openworkServerClient, props.runtimeWorkspaceId]);

  const queryClient = useQueryClient();
  const persistAuthorizedFolders = useCallback(async (nextFolders: string[]) => {
    const openworkClient = props.openworkServerClient;
    const openworkWorkspaceId = props.runtimeWorkspaceId;
    if (!openworkClient || !openworkWorkspaceId || !canWriteConfig) {
      setAuthorizedFoldersError(t("context_panel.writable_workspace_required"));
      return false;
    }

    setAuthorizedFoldersSaving(true);
    setAuthorizedFoldersError(null);
    setAuthorizedFoldersStatus(t("context_panel.saving_folders"));

    try {
      const response = await openworkClient.setAuthorizedFolders(openworkWorkspaceId, nextFolders);
      setAuthorizedFolders(response.folders);
      void queryClient.invalidateQueries({ queryKey: sandboxStatusQueryKey({ client: openworkClient, workspaceId: openworkWorkspaceId }) });
      setAuthorizedFoldersStatus(
        buildAuthorizedFoldersStatus(
          response.hiddenCount,
          t("context_panel.folders_updated"),
        ),
      );
      props.onConfigUpdated();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : safeStringify(error);
      setAuthorizedFoldersError(message);
      setAuthorizedFoldersStatus(null);
      return false;
    } finally {
      setAuthorizedFoldersSaving(false);
    }
  }, [canWriteConfig, props.onConfigUpdated, props.openworkServerClient, props.runtimeWorkspaceId, queryClient]);

  const removeAuthorizedFolder = useCallback(async (folder: string) => {
    const nextFolders = authorizedFolders.filter((entry) => entry !== folder);
    await persistAuthorizedFolders(nextFolders);
  }, [authorizedFolders, persistAuthorizedFolders]);

  const pickAuthorizedFolder = useCallback(async () => {
    if (!canUseNativeFilePicker) return;
    try {
      const selection = await pickDirectory({
        title: t("onboarding.authorize_folder"),
      });
      const folder =
        typeof selection === "string"
          ? selection
          : Array.isArray(selection)
            ? selection[0]
            : null;
      const normalized = normalizeAuthorizedFolderPath(folder);
      const workspaceRoot = normalizeAuthorizedFolderPath(workspaceRootFolder);
      if (!normalized) return;
      if (workspaceRoot && normalized === workspaceRoot) {
        setAuthorizedFoldersStatus(t("context_panel.workspace_root_available"));
        setAuthorizedFoldersError(null);
        return;
      }
      if (authorizedFolders.includes(normalized)) {
        setAuthorizedFoldersStatus(t("context_panel.folder_already_authorized"));
        setAuthorizedFoldersError(null);
        return;
      }
      await persistAuthorizedFolders([...authorizedFolders, normalized]);
    } catch (error) {
      const message = error instanceof Error ? error.message : safeStringify(error);
      setAuthorizedFoldersError(message);
    }
  }, [authorizedFolders, canUseNativeFilePicker, persistAuthorizedFolders, workspaceRootFolder]);

  const loadedCurrent = loaded?.client === props.openworkServerClient
    && loaded.workspaceId === props.runtimeWorkspaceId && loaded.attempt === loadAttempt;
  const loading = props.workspaceState === "discovering" || (canReadConfig && (!loadedCurrent || authorizedFoldersLoading));
  const loadFailed = loadedCurrent && !loaded.success;
  const ready = canReadConfig && !loading && !loadFailed;
  const marked = useRef(false);
  const markReady = useCallback((element: HTMLElement | null) => {
    if (!element || !ready || marked.current) return;
    marked.current = true;
    performance.mark("openwork:permissions:folders-ready");
  }, [ready]);

  return (
    <section ref={markReady} data-testid="authorized-folders-panel" data-ready={ready ? "true" : undefined}>
    <LayoutSectionItem className="gap-6">
      <LayoutSectionItemHeader>
        <LayoutSectionItemTitle>
          {t("context_panel.authorized_folders")}
        </LayoutSectionItemTitle>
        <LayoutSectionItemDescription>
          {props.scope ?? t("context_panel.authorized_folders_desc")}
        </LayoutSectionItemDescription>
        {canUseNativeFilePicker ? (
          <LayoutSectionItemHeaderActions>
            <Button
              onClick={() => void pickAuthorizedFolder()}
              disabled={loading || loadFailed || authorizedFoldersSaving || !canPickAuthorizedFolder}
            >
              <Plus className="size-4" />
              {t("common.add_folder")}
            </Button>
          </LayoutSectionItemHeaderActions>
        ) : null}
      </LayoutSectionItemHeader>

      {loading ? <Skeleton className="h-12 w-full" /> : props.workspaceState === "timed-out" || props.workspaceState === "disconnected" ? (
        <SettingsNotice>
          {props.workspaceState === "timed-out" ? t("settings.permissions_discovery_timeout") : authorizedFoldersHint} <Button variant="link" size="sm" className="h-auto px-1" onClick={props.onRetryDiscovery}>{t("common.retry")}</Button>
        </SettingsNotice>
      ) : loadFailed ? (
        <SettingsNotice tone="error">
          {t("sandbox.folders_error")} <Button variant="link" size="sm" className="h-auto px-1" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>{t("common.retry")}</Button>
        </SettingsNotice>
      ) : !canReadConfig ? (
        <SettingsNotice>
          {authorizedFoldersHint ?? t("context_panel.authorized_folders_no_access")}
        </SettingsNotice>
      ) : (
        <>
          {visibleAuthorizedFolders.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {visibleAuthorizedFolders.map((folder) => (
                <AuthorizedFolderItem
                  key={folder}
                  folder={folder}
                  workspaceRootFolder={workspaceRootFolder}
                  authorizedFoldersLoading={authorizedFoldersLoading}
                  authorizedFoldersSaving={authorizedFoldersSaving}
                  canWriteConfig={canWriteConfig}
                  onRemove={removeAuthorizedFolder}
                />
              ))}
            </ul>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia>
                  <Folder className="text-muted-foreground" />
                </EmptyMedia>
                <EmptyTitle>
                  {t("context_panel.no_external_folders")}
                </EmptyTitle>
                {props.scope ? null : <EmptyDescription>
                  {canUseNativeFilePicker
                    ? t("context_panel.add_folder_hint")
                    : t("context_panel.manage_folders_from_workspace")}
                </EmptyDescription>}
              </EmptyHeader>
            {canUseNativeFilePicker ? (
              <EmptyContent>
                <Button
                  onClick={() => void pickAuthorizedFolder()}
                  disabled={loading || loadFailed || authorizedFoldersSaving || !canPickAuthorizedFolder}
                >
                  <Plus className="size-4" />
                  {t("common.add_folder")}
                </Button>
              </EmptyContent>
            ) : null}
            </Empty>
          )}

          {authorizedFoldersStatus ? (
            <SettingsNotice>{authorizedFoldersStatus}</SettingsNotice>
          ) : null}
          {authorizedFoldersError ? (
            <SettingsNotice tone="error">{authorizedFoldersError}</SettingsNotice>
          ) : null}
        </>
      )}
    </LayoutSectionItem>
    </section>
  );
}
