/** @jsxImportSource react */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { buildFileActions } from "@/components/ui/file-actions/build-file-actions";
import { FileActionMenu } from "@/components/ui/file-actions/file-action-menu";
import type { FileEditorSaveState } from "@/components/ui/file-actions/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, Ellipsis, ExternalLink, FolderOpen, PanelLeftClose, PanelLeftOpen, Printer, RefreshCw, X } from "lucide-react";
import { documentTitle } from "@openwork/artifacts/artifact";
import { toast } from "sonner";
import { featureAnalytics } from "@/app/lib/analytics";
import { t } from "@/i18n";

import { OpenworkServerError, type OpenworkWorkspaceCatalogEntry } from "@/app/lib/openwork-server";
import { useOfficeVisualReview, type OpenTargetFileActions, type OpenTargetOptions } from "@/lib/target-provider";
import { officePreviewFormat } from "@/components/ui/file-actions/can-preview-in-panel";
import { markFeatureUsed } from "@/app/lib/den";
import { listsFiles, type ArtifactFileService } from "./artifact-file-service";
import { fileEditorStateKey, useFileEditorState, type FileEditorIdentity } from "./file-actions/file-editor-state";
import { bindArtifactHeaderController } from "./file-actions/run-file-action";
import { canPrintMarkdownDocument, printMarkdownDocument, renderedMarkdownText } from "./markdown-document-export";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { usePlatform } from "@/react-app/kernel/platform";
import { type ArtifactPanelTab, usePanelTabStore } from "../panel/panel-tab-store";
import { isCollectibleArtifactTarget, openTargetFromWorkspaceFile, type BinaryData, type Data, type OpenTarget, type TextData } from "./open-target";
import { runnablePage } from "./runnable-page";
import { HTMLPreview, ImagePreview, MarkdownPreview, OfficePreviewLoading, PdfPreview, PlainText, PreviewError, PreviewLoading, PreviewUnavailable } from "./preview";

const ArtifactTextEditor = lazy(() =>
  import("./artifact-text-editor").then((module) => ({ default: module.ArtifactTextEditor })),
);
const ArtifactSpreadsheetEditor = lazy(() =>
  import("./artifact-spreadsheet-editor").then((module) => ({ default: module.ArtifactSpreadsheetEditor })),
);
const ArtifactOfficePreview = lazy(() =>
  import("./artifact-office-preview").then((module) => ({ default: module.ArtifactOfficePreview })),
);
const OfficeVisualPreview = lazy(() =>
  import("@openwork/artifacts/office-visual-preview").then((module) => ({ default: module.OfficeVisualPreview })),
);
const ArtifactCodeView = lazy(() =>
  import("./artifact-code-view").then((module) => ({ default: module.ArtifactCodeView })),
);
const WorkspaceFileTree = lazy(() =>
  import("./workspace-file-tree").then((module) => ({ default: module.WorkspaceFileTree })),
);

const EMPTY_TRANSCRIPT_TARGETS: OpenTarget[] = [];
const FILE_VIEWS = [{ value: "preview", label: "Preview" }, { value: "code", label: "Code" }] as const;
type ArtifactPanelProps = OpenTargetFileActions & {
  sessionId: string;
  tab: ArtifactPanelTab;
  client: ArtifactFileService | null;
  workspaceId: string | null;
  workspaceRoot: string;
  onOpenTarget?: (target: OpenTarget, options?: OpenTargetOptions) => void;
  isLocalWorkspace?: boolean;
  readOnly?: boolean;
  runPages?: boolean;
  tabNamesFile?: boolean;
  onClose: () => void;
};

type ArtifactPanelViewProps = OpenTargetFileActions & {
  sessionId: string;
  client: ArtifactFileService;
  workspaceId: string;
  workspaceRoot: string;
  onOpenTarget?: (target: OpenTarget, options?: OpenTargetOptions) => void;
  isLocalWorkspace?: boolean;
  readOnly?: boolean;
  runPages?: boolean;
  tabNamesFile?: boolean;
  target: OpenTarget;
  onClose: () => void;
};

type ArtifactQueryState =
  | (TextData & { updatedAt: number | null })
  | (BinaryData & { contentType: string | null; updatedAt: number | null });

type SaveArtifactInput = Data & { baseUpdatedAt: number | null; textEditor?: boolean };

export function isTextContent(target: Pick<OpenTarget, "preview" | "value">): boolean {
  return ["markdown", "code", "text", "sheet", "html"].includes(target.preview) && !/\.(xlsx|xls|ods)$/i.test(target.value);
}

export function ArtifactPanel({ sessionId, tab, client, workspaceId, workspaceRoot, onOpenTarget, isLocalWorkspace, readOnly, runPages, tabNamesFile, unifiedFileActionsEnabled, fileActionController, onClose }: ArtifactPanelProps) {
  const transcriptTargets = usePanelTabStore((state) => state.transcriptArtifactTargets[sessionId] ?? EMPTY_TRANSCRIPT_TARGETS);
  const artifactTargets = useMemo(() => transcriptTargets.filter(isCollectibleArtifactTarget), [transcriptTargets]);
  const target = tab.target ?? artifactTargets.find((item) => item.id === tab.id) ?? null;

  if (!target || !client || !workspaceId) {
    return null;
  }

  return (
    <ArtifactPanelView
      key={unifiedFileActionsEnabled ? JSON.stringify([fileActionController?.runtime.runtimeKey, workspaceId, sessionId, target.id, target.fileScope, target.value]) : undefined}
      sessionId={sessionId}
      client={client}
      workspaceId={workspaceId}
      workspaceRoot={workspaceRoot}
      onOpenTarget={onOpenTarget}
      isLocalWorkspace={isLocalWorkspace}
      readOnly={readOnly}
      runPages={runPages}
      tabNamesFile={tabNamesFile}
      unifiedFileActionsEnabled={unifiedFileActionsEnabled}
      fileActionController={fileActionController}
      target={target}
      onClose={onClose}
    />
  );
}

function ArtifactPanelView({ sessionId, client, workspaceId, workspaceRoot, target, onOpenTarget, isLocalWorkspace, readOnly = false, runPages = false, tabNamesFile = false, unifiedFileActionsEnabled, fileActionController, onClose }: ArtifactPanelViewProps) {
  const [failure, setFailure] = useState<{ owner: string; title: string; details: string; textSave: boolean } | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const controller = unifiedFileActionsEnabled ? fileActionController : undefined;
  const { fileScope } = target;
  const actionTarget = controller?.normalizeTarget(target);
  const editorScope = fileScope ?? "workspace";
  const editorIdentity: FileEditorIdentity | undefined = controller && target.kind === "file" ? {
    runtimeKey: controller.runtime.runtimeKey, workspaceId, path: target.value, scope: editorScope,
    conversationSessionId: sessionId,
  } : undefined;
  const headerController = controller && editorIdentity ? bindArtifactHeaderController(controller, client, target, editorIdentity, sessionId) : controller;
  const editorKey = editorIdentity ? fileEditorStateKey(editorIdentity) : undefined;
  const editorState = useFileEditorState((state) => editorKey ? state.entries.get(editorKey) : undefined);
  const actions = controller && actionTarget ? buildFileActions({ target: actionTarget, runtime: controller.runtime, surface: "artifact-header", editorState }) : [];
  const owner = JSON.stringify([sessionId, workspaceId, target.id]);
  const reportFailure = (title: string, error: unknown, textSave = false) => setFailure({ owner, title, details: error instanceof Error ? error.message : String(error), textSave });
  const clearTextSaveFailure = () => {
    failedDraftRef.current = null;
    setFailure((current) => current?.owner === owner && current.textSave ? null : current);
  };
  const platform = usePlatform();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [sourceOwner, setSourceOwner] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const lastSyncedRef = useRef<string | null>(null);
  const failedDraftRef = useRef<string | null>(null);
  const draftRef = useRef("");
  const pendingTextSave = useRef<Promise<boolean> | null>(null);
  const activeEditor = useRef(false);
  const publishEditorState = (state: FileEditorSaveState | undefined) => {
    if (editorIdentity && activeEditor.current) useFileEditorState.getState().setFileState(editorIdentity, state);
  };
  const officeVisualReview = useOfficeVisualReview();
  const officeFormat = target.kind === "file" ? officePreviewFormat(target.preview, target.value, officeVisualReview) : null;
  const hasOfficePreview = officeFormat !== null;
  const visual = officeVisualReview && hasOfficePreview;
  const usesObjectUrl = ["image", "pdf", "html"].includes(target.preview);
  const isMermaidArtifact = target.kind === "file" && /\.mmd$/i.test(target.value);
  const isDirectTextEdit = !readOnly && isTextContent(target) && target.preview === "text";
  const isDirectCodeEdit = !readOnly && target.kind === "file" && target.preview === "code";
  const canListFiles = listsFiles(client);
  const canUseDesktopWorkspaceActions = Boolean(isLocalWorkspace && onOpenTarget && platform.capabilities.revealInFileManager);
  const canUseDesktopFileActions = target.kind === "file" && canUseDesktopWorkspaceActions;
  const workspaceName = workspaceRoot.split(/[/\\]/).filter(Boolean).pop() ?? "Workspace";

  const openWorkspaceFile = (entry: { path: string; size: number; mtimeMs: number }) => {
    const nextTarget = openTargetFromWorkspaceFile(entry.path, { size: entry.size, updatedAt: entry.mtimeMs });
    if (!nextTarget) return;
    usePanelTabStore.getState().openTab(sessionId, {
      id: nextTarget.id,
      type: "artifact",
      label: nextTarget.name,
      preview: nextTarget.preview,
      target: controller ? { ...nextTarget, fileScope: "workspace" } : nextTarget,
    });
  };

  const queryKey = ["artifact-panel", workspaceId, sessionId, fileScope ?? null, target.id, target.updatedAt ?? null, client.revision ?? null];
  const { data, dataUpdatedAt, error, isError, isFetching, isLoading, refetch } = useQuery<ArtifactQueryState>({
    queryKey,
    queryFn: async () => {
      if (target.kind === "url") {
        throw new Error("URLs open in browser tabs.");
      }
      else if (target.exists === false) {
        throw new Error("File not found in this workspace.");
      }

      if (isTextContent(target)) {
        const result = await client.readWorkspaceFile(workspaceId, target.value, { sessionId, fileScope });

        return { kind: "text", data: result.content, updatedAt: result.updatedAt ?? null };
      }

      const result = await client.downloadWorkspaceFile(workspaceId, target.value, { sessionId, fileScope });

      return { kind: "binary", data: result.data, contentType: result.contentType, updatedAt: target.updatedAt ?? null };
    },
    ...(client.retry === undefined ? {} : { retry: client.retry }),
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  const pageSource = target.preview === "html" && data?.kind === "text" ? data.data : null;
  const page = useQuery({
    queryKey: [...queryKey, "page", data?.updatedAt ?? null, pageSource?.length ?? null, dataUpdatedAt],
    enabled: runPages && pageSource !== null,
    queryFn: () => runnablePage(pageSource ?? "", target.value, async (path) =>
      (await client.readWorkspaceFile(workspaceId, path, { sessionId, fileScope })).content),
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const pageContent = runPages ? page.data ?? (page.isError ? pageSource : null) : pageSource;
  const hasSourceView = readOnly && (target.preview === "html" || target.preview === "markdown") && data?.kind === "text";
  const showSource = hasSourceView && sourceOwner === owner;

  const showVisual = visual && data?.kind === "binary" && !isError;
  const previewedOwner = useRef<string | null>(null);
  const reviewedOwner = useRef<string | null>(null);
  const recordPreview = (node: HTMLDivElement | null) => {
    if (!node || !data) return;
    if (showVisual && reviewedOwner.current !== owner) {
      reviewedOwner.current = owner;
      markFeatureUsed("officeVisualReview");
    }
    if (previewedOwner.current === owner) return;
    if (data.kind === "binary" && !hasOfficePreview && !["image", "pdf", "html", "sheet"].includes(target.preview)) return;
    previewedOwner.current = owner;
    featureAnalytics.filePreviewed(target.preview);
  };

  const [binaryObjectUrl, setBinaryObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!usesObjectUrl || data?.kind !== "binary") {
      setBinaryObjectUrl(null);

      return;
    }

    const fallbackType = target.preview === "pdf" ? "application/pdf" : "application/octet-stream";
    const url = URL.createObjectURL(new Blob([data.data], { type: data.contentType ?? fallbackType }));

    setBinaryObjectUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [data, target.preview, usesObjectUrl]);

  useEffect(() => {
    setEditing(false);
    setDraft("");
    lastSyncedRef.current = null;
    failedDraftRef.current = null;
    draftRef.current = "";
    activeEditor.current = true;
    return () => {
      activeEditor.current = false;
      if (editorIdentity) useFileEditorState.getState().setFileState(editorIdentity, undefined);
    };
  }, [target.id, workspaceId, editorKey]);

  useEffect(() => {
    if (data?.kind === "text" && (data.data !== lastSyncedRef.current || (editorIdentity && failedDraftRef.current !== null))) {
      lastSyncedRef.current = data.data;
      draftRef.current = data.data;
      setDraft(data.data);
      if (editorIdentity && (editing || isDirectTextEdit || isDirectCodeEdit || failedDraftRef.current !== null)) {
        clearTextSaveFailure();
        publishEditorState({ editor: "text", status: "clean" });
      }
    }
  }, [data]);

  const { mutate, mutateAsync, isPending: isSaving } = useMutation({
    onMutate: () => ({ owner, fileType: target.preview }),
    mutationFn: async (input: SaveArtifactInput) => {
      if (target.kind !== "file") {
        throw new Error("Cannot save non-file artifact.");
      }

      if (input.kind === "text") {
        return client.writeWorkspaceFile(workspaceId, { path: target.value, content: input.data, baseUpdatedAt: input.baseUpdatedAt, sessionId, fileScope });
      }

      return client.writeWorkspaceBinaryFile(workspaceId, { path: target.value, data: input.data, baseUpdatedAt: input.baseUpdatedAt, sessionId, fileScope });
    },
    onSuccess: (result, input, context) => {
      featureAnalytics.fileEdited(context?.fileType ?? target.preview);
      if (context?.owner !== owner) return;
      setFailure((current) => current?.owner === owner ? null : current);
      queryClient.setQueryData<ArtifactQueryState>(
        queryKey,
        input.kind === "text"
          ? { kind: "text", data: input.data, updatedAt: result.updatedAt ?? null }
          : { kind: "binary", data: input.data, contentType: data?.kind === "binary" ? data.contentType : null, updatedAt: result.updatedAt ?? null },
      );

      if (input.kind === "text") {
        lastSyncedRef.current = input.data;
        failedDraftRef.current = null;
      }
    },
    onError: (cause, input, context) => {
      if (context?.owner !== owner) return;
      if (input.kind === "text" && (!controller || input.textEditor)) {
        failedDraftRef.current = input.data;
      }

      reportFailure("Could not save changes. Check the file before saving again.", cause, Boolean(input.textEditor));
    },
  });

  function flushTextSave(): Promise<boolean> {
    if (pendingTextSave.current) return pendingTextSave.current;
    if (!activeEditor.current) return Promise.resolve(false);
    if (draftRef.current === lastSyncedRef.current) {
      clearTextSaveFailure();
      publishTextDraftState();
      return Promise.resolve(true);
    }
    const pending = Promise.resolve().then(async () => {
      try {
        while (activeEditor.current && draftRef.current !== lastSyncedRef.current) {
          const latest = queryClient.getQueryData<ArtifactQueryState>(queryKey);
          if (latest?.kind !== "text") return false;
          await mutateAsync({ kind: "text", data: draftRef.current, baseUpdatedAt: latest.updatedAt, textEditor: true });
        }
        return activeEditor.current;
      } catch {
        return false;
      } finally {
        pendingTextSave.current = null;
        if (failedDraftRef.current === draftRef.current) publishEditorState({ editor: "text", status: "save-failed" });
        else publishTextDraftState();
      }
    });
    pendingTextSave.current = pending;
    publishEditorState({ editor: "text", status: "saving", flushSave: flushTextSave });
    return pending;
  }

  function publishTextDraftState() {
    if (pendingTextSave.current) return;
    if (failedDraftRef.current === draftRef.current) publishEditorState({ editor: "text", status: "save-failed" });
    else if (draftRef.current !== lastSyncedRef.current) publishEditorState({ editor: "text", status: "dirty", flushSave: flushTextSave });
    else publishEditorState({ editor: "text", status: "clean" });
  }

  const changeDraft = (value: string) => {
    draftRef.current = value;
    setDraft(value);
    if (editorIdentity) publishTextDraftState();
  };

  const downloadFile = async (path: string, name: string) => {
    const result = await client.downloadWorkspaceFile(workspaceId, path, { sessionId, fileScope: path === target.value ? fileScope : "workspace" });
    const url = URL.createObjectURL(new Blob([result.data], { type: result.contentType ?? "application/octet-stream" }));
    const anchor = document.createElement("a");

    anchor.href = url;
    anchor.download = name;
    anchor.click();
    featureAnalytics.fileDownloaded();

    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const openFileExternally = async (path: string) => {
    const fileTarget = path === target.value ? target : openTargetFromWorkspaceFile(path);
    if (fileTarget) onOpenTarget?.(fileTarget, { external: true });
  };

  const revealFile = async (path: string) => {
    const fileTarget = path === target.value ? target : openTargetFromWorkspaceFile(path);
    if (fileTarget) onOpenTarget?.(fileTarget, { external: true, reveal: true });
  };

  const download = async () => {
    if (target.kind === "url") {
      return;
    }

    await downloadFile(target.value, target.name).catch((error: unknown) => reportFailure("Could not download this file. Try again.", error));
  };

  const openExternal = async () => {
    if (target.kind === "url") {
      window.open(target.value, "_blank", "noopener,noreferrer");

      return;
    }

    await openFileExternally(target.value);
  };

  const revealExternal = async () => {
    if (target.kind !== "file") return;
    await revealFile(target.value);
  };

  const isTextEditing = data?.kind === "text" && (editing || isDirectTextEdit);
  const isEditingSurface = data?.kind === "text" && (editing || isDirectTextEdit || isDirectCodeEdit);
  const isDirty = data?.kind === "text" && draft !== data.data;
  useLayoutProtection(Boolean((isEditingSurface && (isSaving || isDirty)) || editorState?.status === "save-failed" || failedDraftRef.current !== null));
  const markdownPreviewRef = useRef<HTMLDivElement>(null);
  const isMarkdownDocument = officeVisualReview && target.kind === "file" && target.preview === "markdown" && !isMermaidArtifact;
  const markdownContent = data?.kind === "text" ? data.data : undefined;
  const headerTitle = useMemo(() => isMarkdownDocument && !editing ? documentTitle(target.name, markdownContent) : target.name,
    [editing, isMarkdownDocument, markdownContent, target.name]);
  const showMarkdownActions = isMarkdownDocument && !editing && !showSource && !isError && Boolean(markdownContent?.trim());
  const canCopyMarkdown = typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function";
  const documentBody = () => markdownPreviewRef.current?.querySelector<HTMLElement>(".markdown-content");
  const copyMarkdown = async () => {
    const body = documentBody();
    if (!body) return;
    const text = renderedMarkdownText(body);
    if (!text) {
      toast.info("There is no text to copy.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied document text");
    } catch {
      toast.error("Could not copy document text. Select the text to copy it.");
    }
  };
  const printMarkdown = () => {
    const body = documentBody();
    if (!body) return;
    try {
      printMarkdownDocument(body, headerTitle);
    } catch {
      toast.error("Could not print this document. Try opening it in a browser that supports printing.");
    }
  };

  useEffect(() => {
    if (
      target.kind !== "file" ||
      data?.kind !== "text" ||
      !(editing || isDirectTextEdit || isDirectCodeEdit) ||
      isSaving ||
      draft === data.data ||
      draft === failedDraftRef.current
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (editorIdentity) void flushTextSave();
      else mutate({ kind: "text", data: draft, baseUpdatedAt: data.updatedAt });
    }, 600);

    return () => window.clearTimeout(timer);
  }, [draft, data, editing, isDirectTextEdit, isDirectCodeEdit, isSaving, target.kind, mutate, editorKey]);

  const saveSpreadsheetContent = async (payload: Data) => {
    if (target.kind !== "file") {
      return;
    }

    await mutateAsync({
      ...payload,
      baseUpdatedAt: data?.kind === payload.kind ? data.updatedAt : target.updatedAt ?? null,
    });
  };

  const renderPreview = showVisual ? (fallback: React.ReactNode) => (
    <Suspense fallback={<OfficePreviewLoading visual />}>
      <OfficeVisualPreview
        key={owner}
        bytes={data.data}
        filename={target.value.split(/[/\\]/).pop() || target.name}
        fallback={fallback}
      />
    </Suspense>
  ) : undefined;
  const originalPreview = officeFormat && officeFormat !== "xlsx" && data?.kind === "binary" ? (
    <Suspense fallback={<OfficePreviewLoading />}>
      <ArtifactOfficePreview format={officeFormat} bytes={data.data} />
    </Suspense>
  ) : null;

  const retryTextSave = editorState?.editor === "text" && editorState.status === "save-failed"
    ? <Button variant="ghost" size="xs" onClick={() => void flushTextSave()}>{t("file_actions.retry_save")}</Button>
    : null;

  const saving = Boolean(isEditingSurface && (isSaving || isDirty));
  const reloading = isFetching || page.isFetching;
  const panel = (
    <div ref={recordPreview} className="flex h-full min-h-0 flex-col bg-background">
      {failure?.owner === owner ? <div className="shrink-0 px-3 py-2"><TaskRecovery compact title={failure.title} technicalDetails={failure.details}
        actions={<>{retryTextSave}<Button variant="ghost" size="xs" onClick={() => setFailure(null)}>Dismiss</Button></>} /></div> : null}
      <PublicPart path="artifacts.panel.toolbar" value={{ preview: target.preview, readOnly, editing: isEditingSurface }}>
        <div className="shrink-0 border-b border-border bg-background mac:bg-background/80 mac:backdrop-blur-2xl mac:backdrop-saturate-150">
          <div className="flex h-10 items-center gap-2 pe-2 ps-2">
            {canListFiles ? (
              <PublicPart path="artifacts.panel.treeToggle" value={{ Icon: treeOpen ? PanelLeftClose : PanelLeftOpen, expanded: treeOpen,
                label: treeOpen ? "Hide workspace files" : "Show workspace files", invoke: () => setTreeOpen((value) => !value) }}>
                {({ Icon, label, invoke }) => <Tooltip>
                  <TooltipTrigger render={<Button variant="ghost" size="icon-sm" onClick={invoke} aria-label={label}><Icon /></Button>} />
                  <TooltipContent>{label}</TooltipContent>
                </Tooltip>}
              </PublicPart>
            ) : null}
            <div className="min-w-0 flex-1 flex items-center gap-1.5">
              <PublicPart path="artifacts.panel.heading" value={{ preview: target.preview, accessibleOnly: tabNamesFile }}>
                <h3 className={tabNamesFile ? "sr-only" : "min-w-0 truncate text-sm font-medium text-foreground"} title={headerTitle !== target.name ? target.name : undefined}>
                  {headerTitle}
                </h3>
              </PublicPart>
              <PublicPart path="artifacts.panel.status" value={{ missing: target.exists === false, saving, saveFailed: Boolean(retryTextSave) }}>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {target.exists === false ? "missing" : retryTextSave ? t("file_actions.save_failed") : isEditingSurface ? (saving ? "Saving\u2026" : "Saved") : ""}
                </span>
                {failure?.owner !== owner ? retryTextSave : null}
              </PublicPart>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!readOnly && isTextContent(target) && data?.kind === "text" && !isDirectTextEdit && !isDirectCodeEdit ? (
                <PublicPart path="artifacts.panel.edit" value={{ editing, label: editing ? "Done" : "Edit", title: editing ? "Stop editing" : "Edit artifact" }}>
                  {({ label, title }) => <Tooltip>
                    <TooltipTrigger render={<Button variant="ghost" size="sm" onClick={() => {
                      if (editing && editorState?.editor === "text" && editorState.status === "dirty") void flushTextSave();
                      setEditing((value) => !value);
                    }}>{label}</Button>} />
                    <TooltipContent>{title}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {hasSourceView ? (
                <PublicPart path="artifacts.panel.view" value={{ label: "File view", source: showSource }}>
                  {({ label }) => <ToggleGroup value={[showSource ? "code" : "preview"]} onValueChange={(values) => { if (values.length) setSourceOwner(values[0] === "code" ? owner : null); }}
                    variant="segmented" spacing={0.5} size="xs" aria-label={label}>
                    {FILE_VIEWS.map((option) => <ToggleGroupItem key={option.value} value={option.value} data-testid={`file-view-${option.value}`}>
                      <PublicPart path="artifacts.panel.view.option" value={{ label: option.label, mode: option.value, selected: (option.value === "code") === showSource }}>
                        {({ label }) => label}
                      </PublicPart>
                    </ToggleGroupItem>)}
                  </ToggleGroup>}
                </PublicPart>
              ) : null}
              {readOnly ? (
                <PublicPart path="artifacts.panel.reload" value={{ Icon: RefreshCw, label: "Reload file", disabled: reloading }}>
                  {({ Icon, label }) => <Tooltip>
                    <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} disabled={reloading} onClick={() => void refetch()}>
                      <Icon className={reloading ? "animate-spin" : undefined} />
                    </Button>} />
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {showMarkdownActions && canCopyMarkdown ? (
                <PublicPart path="artifacts.panel.copy" value={{ Icon: Copy, label: "Copy document text" }}>
                  {({ Icon, label }) => <Tooltip>
                    <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} onClick={() => void copyMarkdown()}><Icon /></Button>} />
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {showMarkdownActions && canPrintMarkdownDocument(platform.platform) ? (
                <PublicPart path="artifacts.panel.print" value={{ Icon: Printer, label: "Print or save as PDF" }}>
                  {({ Icon, label }) => <Tooltip>
                    <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} onClick={printMarkdown}><Icon /></Button>} />
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {headerController && actionTarget && actions.length > 0 ? (
                <PublicPart path="artifacts.panel.options" value={{ Icon: Ellipsis, unified: true, readOnly }}>
                  {({ Icon }) => <FileActionMenu
                    open={actionsOpen}
                    onOpenChange={setActionsOpen}
                    controller={headerController}
                    target={actionTarget}
                    actions={actions}
                    contentProps={{ align: "end", anchor: menuTriggerRef, finalFocus: menuTriggerRef }}
                    trigger={<DropdownMenuTrigger render={<Button ref={menuTriggerRef} variant="ghost" size="icon-sm" aria-label={t("file_actions.actions_for_file", { name: target.name })}>
                      <Icon />
                    </Button>} onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setActionsOpen(true);
                    }} onKeyDown={(event) => {
                      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                      event.preventDefault();
                      event.stopPropagation();
                      setActionsOpen(true);
                    }} />}
                  />}
                </PublicPart>
              ) : !controller && (target.kind === "file" || target.kind === "url") ? (
                <PublicPart path="artifacts.panel.options" value={{ Icon: Ellipsis, unified: false, readOnly }}>
                  {({ Icon }) => <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Artifact actions"><Icon /></Button>} />
                    <DropdownMenuContent align="end">
                      {target.kind === "file" ? (
                        <PublicPart path="artifacts.panel.options.download" value={{ Icon: Download, label: "Download" }}>
                          {({ Icon, label }) => <DropdownMenuItem onClick={() => void download()}><Icon /> {label}</DropdownMenuItem>}
                        </PublicPart>
                      ) : null}
                      {canUseDesktopFileActions ? (
                        <PublicPart path="artifacts.panel.options.reveal" value={{ Icon: FolderOpen, label: "Show in folder" }}>
                          {({ Icon, label }) => <DropdownMenuItem onClick={() => void revealExternal()}><Icon /> {label}</DropdownMenuItem>}
                        </PublicPart>
                      ) : null}
                      {target.kind === "url" || canUseDesktopFileActions ? (
                        <PublicPart path="artifacts.panel.options.openExternal" value={{ Icon: ExternalLink, label: "Open externally" }}>
                          {({ Icon, label }) => <DropdownMenuItem onClick={() => void openExternal()}><Icon /> {label}</DropdownMenuItem>}
                        </PublicPart>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>}
                </PublicPart>
              ) : null}
              <PublicPart path="artifacts.panel.close" value={{ Icon: X, label: "Close artifact" }}>
                {({ Icon, label }) => <Tooltip>
                  <TooltipTrigger render={<Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={label}><Icon /></Button>} />
                  <TooltipContent>{label}</TooltipContent>
                </Tooltip>}
              </PublicPart>
            </div>
          </div>
        </div>
      </PublicPart>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {treeOpen && listsFiles(client) ? (
          <Suspense fallback={<div className="w-40 shrink-0 border-r border-border bg-muted/20" />}>
            <WorkspaceFileTree
              client={client}
              workspaceId={workspaceId}
              workspaceName={workspaceName}
              selectedPath={controller && target.fileScope === "conversation" ? "" : target.value}
              onOpenFile={openWorkspaceFile}
              unifiedMenu={controller ? { controller, surface: "viewer-tree" } : undefined}
              fileActions={controller ? undefined : [
                { id: "download", label: "Download", run: (entry) => void downloadFile(entry.path, entry.path.split(/[/\\]/).pop() ?? entry.path) },
                ...(canUseDesktopWorkspaceActions
                  ? [
                    { id: "reveal", label: "Show in folder", run: (entry: OpenworkWorkspaceCatalogEntry) => void revealFile(entry.path) },
                    { id: "open-external", label: "Open externally", run: (entry: OpenworkWorkspaceCatalogEntry) => void openFileExternally(entry.path) },
                  ]
                  : []),
              ]}
            />
          </Suspense>
        ) : null}
        <div className="min-w-0 flex-1 overflow-hidden">
          {isLoading || (usesObjectUrl && data?.kind === "binary" && !binaryObjectUrl) ? (
          hasOfficePreview ? <OfficePreviewLoading visual={visual} /> : <PreviewLoading />
        ) : isError ? (
          <PreviewError message={hasOfficePreview && !client.plainErrors
            ? t(error instanceof OpenworkServerError && error.status === 413 ? "artifact.office_too_large" : "artifact.office_unreadable")
            : error instanceof Error ? error.message : "Failed to load artifact"} />
        ) : originalPreview ? (
          renderPreview ? renderPreview(originalPreview) : originalPreview
        ) : data?.kind === "text" && (editing || isDirectTextEdit) ? (
          <TextEditor value={draft} language={target.preview === "markdown" ? "markdown" : "text"} onChange={changeDraft} />
        ) : showSource && data?.kind === "text" ? (
          <Suspense fallback={<PreviewLoading />}>
            <ArtifactCodeView key={dataUpdatedAt} name={target.name} path={target.value} content={data.data} version={dataUpdatedAt} />
          </Suspense>
        ) : target.preview === "markdown" && data?.kind === "text" ? (
          <MarkdownPreview ref={markdownPreviewRef} content={data.data} mermaidSource={isMermaidArtifact} />
        ) : target.preview === "code" && data?.kind === "text" ? (
          <Suspense fallback={<PreviewLoading />}>
            <ArtifactCodeView
              name={target.name}
              path={target.value}
              key={readOnly ? dataUpdatedAt : undefined}
              content={data.data}
              editable={isDirectCodeEdit}
              version={readOnly ? dataUpdatedAt : undefined}
              onChange={changeDraft}
            />
          </Suspense>
        ) : target.preview === "sheet" ? (
          <SheetEditor
            key={owner}
            renderPreview={renderPreview}
            name={target.name}
            content={data ?? { kind: "binary", data: new ArrayBuffer(0) }}
            saving={isSaving}
            onSave={readOnly ? undefined : saveSpreadsheetContent}
            onSaveStateChange={editorIdentity ? publishEditorState : undefined}
          />
        ) : target.preview === "html" && data?.kind === "text" ? (
          pageContent === null ? <PreviewLoading /> : <HTMLPreview type="text" title={target.name} content={pageContent} />
        ) : target.preview === "image" && data?.kind === "binary" && binaryObjectUrl ? (
          <ImagePreview src={binaryObjectUrl} alt={target.name} />
        ) : target.preview === "pdf" && data?.kind === "binary" && binaryObjectUrl ? (
          <PdfPreview url={binaryObjectUrl} title={target.name} />
        ) : data?.kind === "binary" && binaryObjectUrl && target.preview === "html" ? (
          <HTMLPreview type="binary" title={target.name} url={binaryObjectUrl} />
        ) : data?.kind === "text" ? (
          <PlainText content={data.data} />
        ) : (
          <PreviewUnavailable />
          )}
        </div>
      </div>
    </div>
  );
  return (
    <PublicPart path="artifacts.panel" value={{ preview: target.preview, readOnly, editing: isEditingSurface, loading: isLoading, failed: isError }}>
      {panel}
    </PublicPart>
  );
}

interface TextEditorProps extends React.ComponentProps<typeof ArtifactTextEditor> {
  value: string;
  language: "markdown" | "text";
  onChange: (value: string) => void;
}

function TextEditor({ value, language, onChange, ...props }: TextEditorProps) {
  return (
    <Suspense fallback={<PreviewLoading />}>
      <ArtifactTextEditor value={value} language={language} onChange={onChange} {...props} />
    </Suspense>
  );
}

function SheetEditor(props: React.ComponentProps<typeof ArtifactSpreadsheetEditor>) {
  return (
    <Suspense fallback={<PreviewLoading />}>
      <ArtifactSpreadsheetEditor {...props} />
    </Suspense>
  );
}
