"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ArtifactHostProvider, ArtifactView, artifactLink, artifactTitle, type ArtifactHostAdapter } from "@openwork/artifacts";
import { RemoteDesktopHostProvider } from "@openwork/remote-desktop";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { useWorkbotRemoteDesktopAdapter, WorkbotComputer } from "./computer";
import { downloadWorkbotFile, inChat, useStopWorkbot, useWorkbotChat, type WorkbotAttachment } from "./data";
import { computerViews, hostFetch, useRetainedSurface, workbotHost } from "./host";
import { WorkbotMarkdown } from "./markdown";
import { OpenFileContext, OpenFileIdContext } from "./open-file";
import { useWideScreen } from "./workspace";
import type { WorkbotViewContext } from "@openwork/types/workbot-context";
import { BrowserPreviewContext, type BrowserPreviewTask, type ScreenView } from "./browser-preview-context";
export { useBrowserPreview, type BrowserPreviewTask } from "./browser-preview-context";

type Opened = { kind: "browser"; view: ScreenView; task: BrowserPreviewTask } | { kind: "file"; file: WorkbotAttachment };

const openedAppSchema = z.object({ html: z.string().min(1), result: z.unknown() });
const calledAppSchema = z.object({ result: z.unknown() });
const previewManifestSchema = z.object({ pages: z.number().int().min(1), width: z.number().int().min(1), height: z.number().int().min(1) });

function useWorkbotArtifactAdapter(chat: string | null): ArtifactHostAdapter {
  const host = workbotHost();
  const orgId = host.identity?.organizationId ?? "";
  const principalId = host.identity?.principalId ?? "";
  const reported = useRef<string | null>(null);
  return useMemo<ArtifactHostAdapter>(
    () => ({
      scopeKey: ["workbot", orgId, principalId, chat ?? "main"],
      hostName: "Workbot",
      theme: "light",
      menuPopupClassName: "workbot",
      workbotCompat: true,
      officeVisualReview: host.officeVisualReview === true && Boolean(orgId && principalId),
      onOfficeVisualReview: () => {
        const scope = JSON.stringify([orgId, principalId, new Date().toISOString().slice(0, 10)]);
        if (reported.current === scope) return;
        reported.current = scope;
        void hostFetch("/v1/workbot/office-visual-review/usage", { method: "POST" })
          .then((response) => response.ok, () => false)
          .then((ok) => { if (!ok && reported.current === scope) reported.current = null; });
      },
      copyLinkFor: (file) => artifactLink(file.id),
      downloadFile: (file) => downloadWorkbotFile(file, chat),
      renderMarkdown: (text) => <WorkbotMarkdown text={text} />,
      fetchFileBytes: async (fileId) => {
        const response = await hostFetch(inChat(`/v1/workbot/files/${fileId}`, chat));
        if (!response.ok) throw new Error("This file is no longer available.");
        return new Uint8Array(await response.arrayBuffer());
      },
      fetchFileBlob: async (fileId, options) => {
        const response = await hostFetch(inChat(`/v1/workbot/files/${fileId}${options?.inline ? "?inline=1" : ""}`, chat));
        if (!response.ok) throw new Error("This file is no longer available.");
        return response.blob();
      },
      fetchPreviewManifest: async (fileId) => {
        const response = await hostFetch(inChat(`/v1/workbot/files/${fileId}/preview`, chat));
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("The preview couldn't load.");
        const parsed = previewManifestSchema.safeParse(await response.json());
        return parsed.success ? parsed.data : null;
      },
      fetchPreviewPage: async (fileId, page) => {
        const response = await hostFetch(inChat(`/v1/workbot/files/${fileId}/preview/${page}`, chat));
        if (!response.ok) throw new Error("This page couldn't load.");
        return response.blob();
      },
      openApp: async (appId) => {
        const { response, payload } = await workbotHost().requestJson(`/v1/workbot/apps/${encodeURIComponent(appId)}/open`, { method: "POST", body: "{}" }, 45_000);
        const opened = openedAppSchema.safeParse(payload);
        if (!response.ok || !opened.success) throw new Error("app_unavailable");
        return opened.data;
      },
      callAppTool: async (appId, name, args) => {
        const { response, payload } = await workbotHost().requestJson(
          `/v1/workbot/apps/${encodeURIComponent(appId)}/call`,
          { method: "POST", body: JSON.stringify({ name, arguments: args }) },
          45_000,
        );
        const called = calledAppSchema.safeParse(payload);
        if (!response.ok || !called.success) throw new Error("That didn't work. Try again.");
        return called.data.result;
      },
    }),
    [chat, orgId, principalId, host.officeVisualReview],
  );
}

/**
 * One panel beside the chat on desktop, or a full-screen sheet on a phone, for whatever the person opened from the
 * conversation: a task's live view (Workbot's browser, or the rest of its computer), or a file Workbot made (an app, a
 * document, a spreadsheet). Opening one replaces the other. Only a tap opens it (S5).
 */
export function BrowserExperience({ children }: { children: ReactNode }) {
  const chat = useWorkbotChat();
  const artifactAdapter = useWorkbotArtifactAdapter(chat);
  const desktopAdapter = useWorkbotRemoteDesktopAdapter(chat);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [context, setContext] = useState<WorkbotViewContext | null>(null);
  const [includeContext, setIncludeContext] = useState(true);
  const contextTab = context?.kind === "browser" ? context.tabId : null;
  useEffect(() => { setIncludeContext(true); }, [contextTab]);
  const wide = useWideScreen();
  const task = opened?.kind === "browser" ? opened.task : null;
  const file = opened?.kind === "file" ? opened.file : null;
  const view = opened?.kind === "browser" ? opened.view : "browser";
  const surface = useRetainedSurface(task !== null ? computerViews(workbotHost()).includes(view) : file !== null);
  const stop = useStopWorkbot();
  const opener = useRef<HTMLElement | null>(null);
  const remember = () => { if (document.activeElement instanceof HTMLElement && !opener.current) opener.current = document.activeElement; };
  const open = useCallback((next: BrowserPreviewTask, nextView: ScreenView = "browser") => { remember(); setOpened({ kind: "browser", view: nextView, task: next }); setExpanded(false); setIncludeContext(true); }, []);
  const update = useCallback((next: BrowserPreviewTask) => setOpened(current => current?.kind === "browser" && current.task.id === next.id && (current.task.status !== next.status || current.task.title !== next.title || current.task.reason !== next.reason) ? { ...current, task: next } : current), []);
  const openFile = useCallback((next: WorkbotAttachment) => {
    if (next.id.startsWith("local-")) return;
    remember();
    setOpened(current => (current?.kind === "file" && current.file.id === next.id ? current : { kind: "file", file: next }));
  }, []);
  const updateFile = useCallback((next: WorkbotAttachment) => setOpened(current => current?.kind === "file" && current.file.id === next.id && current.file.updatedAt !== next.updatedAt ? { kind: "file", file: next } : current), []);
  const close = useCallback(() => {
    setOpened(null);
    setExpanded(false);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }, []);
  useEffect(() => {
    if (!wide || !file) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role='menu'], [role='dialog']")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wide, file, close]);
  const viewer = !surface.open ? null
    : task ? <WorkbotComputer key={`${view}:${task.id}`} task={task} surface={view} onContextChange={setContext} onClose={close} onStop={() => stop.mutateAsync().then(() => undefined)} {...(wide ? { expanded, onExpand: () => setExpanded(value => !value) } : {})} />
    : file ? <ArtifactView key={file.id} file={file} onClose={close} {...(wide ? { expanded, onExpand: () => setExpanded(value => !value) } : {})} />
    : null;
  const panelOpen = surface.open && opened !== null;
  const openFileId = surface.open ? file?.id ?? null : null;
  const label = task ? (view === "computer" ? "Computer preview" : "Browser preview") : file ? artifactTitle(file) : "Preview";
  return <BrowserPreviewContext.Provider value={{ open, update, visible: surface.open && task !== null, panelOpen, file, updateFile, context: surface.open && task && view === "browser" ? context : null, includeContext, setIncludeContext }}>
    <RemoteDesktopHostProvider adapter={desktopAdapter}>
    <ArtifactHostProvider adapter={artifactAdapter} openFile={openFile} openFileId={openFileId}>
    <OpenFileContext.Provider value={openFile}>
    <OpenFileIdContext.Provider value={openFileId}>
    <div className="flex h-full min-h-0 min-w-0 flex-1" data-workbot-browser-layout>
      <div className={`min-h-0 min-w-0 ${wide && panelOpen ? `${expanded ? "hidden" : ""} w-[clamp(400px,33vw,600px)] shrink-0` : "flex-1"}`}>{children}</div>
      {wide && panelOpen ? <aside
        className={`workbot ${file ? "workbot-panel-enter" : ""} flex min-h-0 min-w-0 flex-1 flex-col border-l border-[var(--wb-hairline)] bg-[var(--wb-bg)]`}
        aria-label={label}
        {...(task ? { "data-workbot-browser-panel": view } : { "data-workbot-artifact-panel": "" })}
      >{viewer}</aside> : null}
    </div>
    {!wide ? <Dialog.Root open={surface.open && opened !== null} onOpenChange={next => { if (!next) close(); }}>
      <Dialog.Portal {...surface.portal}>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[var(--wb-ink)]/40" />
        <Dialog.Popup
          className={`workbot ${task ? "workbot-browser-sheet" : "workbot-panel-enter"} fixed inset-0 z-50 flex flex-col overflow-hidden bg-[var(--wb-bg)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] outline-none`}
          {...(task ? { "data-workbot-browser-sheet": view } : { "data-workbot-artifact-sheet": "" })}
        >
          <Dialog.Title className="sr-only">{task?.title ?? label}</Dialog.Title>
          {viewer}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root> : null}
    </OpenFileIdContext.Provider>
    </OpenFileContext.Provider>
    </ArtifactHostProvider>
    </RemoteDesktopHostProvider>
  </BrowserPreviewContext.Provider>;
}
