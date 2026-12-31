/** @jsxImportSource react */
import { documentExcerpt, documentTitle } from "@openwork/artifacts/artifact";
import { FileText } from "lucide-react";
import { PublicPart } from "@openwork/ui/modules";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { MediaViewer, type MediaViewerItem } from "@/components/ui/media-viewer";
import { cn } from "@/lib/utils";
import { desktopBridge } from "@/app/lib/desktop";
import { isElectronRuntime } from "@/app/lib/runtime-env";
import { useFileListPresenter, useOfficeVisualReview, useOpenTargets } from "@/lib/target-provider";
import { useSessionReferencesMaybe } from "@/components/chat/session-reference-context";
import { useUntrustedMarkdown } from "./untrusted-markdown";
import { contextualizeFileTarget, precedingDirectory } from "@/react-app/domains/session/artifacts/path-reference-context";
import { openTargetFromUrl, type OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { openTargetForHref, openTargetFromLocalPath, planFileOpen, resolveCollectibleOpenTarget } from "@/react-app/domains/session/artifacts/resolve-open-target";

import { applyTextHighlights } from "./text-highlights";
import {
  CODE_RUN_BUTTON_HTML,
  createStreamingMarkdownRenderer,
  hasFencedCodeBlock,
  isDocumentOutputPath,
  markdownFileName,
  renderHighlightedMarkdownHtml,
  readHighlightedMarkdownHtml,
  renderMarkdownHtml,
  setCopyButtonState,
  setCodeWrapButtonState,
  syncMarkdownImagePreviews,
  workspaceDocumentLinks,
  type MarkdownBlockHtml,
} from "./markdown-primitive";
import { LinkActionMenu, markdownFileActionTarget, type MarkdownFileMenuState } from "./link-action-menu";
import { decorateGitHubReferences } from "./github-references";
import { useMermaidEnhancer } from "./mermaid";
import { MermaidZoomPortals } from "./mermaid-zoom-viewport";
import { useSelectionStableValue } from "./selection-stability";
import { enhanceNearViewport } from "./near-viewport";

export { renderHighlightedMarkdownHtml, renderMarkdownHtml } from "./markdown-primitive";

const CODE_COPY_RESET_DELAY_MS = 2000;
const CODE_RUN_RESET_DELAY_MS = 2000;

function syncCodeRunButtons(root: HTMLElement, runnable: boolean) {
  for (const block of root.querySelectorAll("[data-openwork-code-run]")) {
    const existing = block.querySelector(":scope > [data-openwork-code-run-button]");
    if (!runnable) existing?.remove();
    else if (!existing) block.insertAdjacentHTML("afterbegin", CODE_RUN_BUTTON_HTML);
  }
}

const MarkdownTableExpandContext = createContext(false);

export function MarkdownTableExpand({ children }: { children: ReactNode }) {
  return <MarkdownTableExpandContext.Provider value={true}>{children}</MarkdownTableExpandContext.Provider>;
}

export type MarkdownMediaLink = { href: string; name: string; kind: "image" | "video"; anchor: HTMLElement };
export type MarkdownMedia = Omit<MarkdownMediaLink, "anchor"> & { key: string; target: OpenTarget | null };
type LoadedImage = Pick<MediaViewerItem, "url" | "loadOriginal"> & { release: () => void };
export type MarkdownMediaRenderer = {
  collect: (root: HTMLElement) => MarkdownMediaLink[];
  render: ((media: MarkdownMedia[]) => ReactNode) | null;
  preview?: (client: NonNullable<ReturnType<typeof useOpenTargets>["client"]>, workspaceId: string, sessionId: string | undefined,
    file: OpenTarget, signal: AbortSignal, element: Element) => Promise<LoadedImage>;
};
export const MarkdownMediaContext = createContext<MarkdownMediaRenderer | null>(null);
const NO_MEDIA: MarkdownMedia[] = [];

export function MarkdownMediaLinksOnly({ children }: { children: ReactNode }) {
  const media = useContext(MarkdownMediaContext);
  const value = useMemo(() => media && { ...media, render: null }, [media]);
  return <MarkdownMediaContext.Provider value={value}>{children}</MarkdownMediaContext.Provider>;
}

export type RenderedMarkdownListener = (root: HTMLElement, source: string) => void | (() => void);

type MarkdownBlockInnerProps = {
  onRenderedMarkdown?: RenderedMarkdownListener;
  className?: string;
  text: string;
  streaming?: boolean;
  finalAssistantReply?: boolean;
  sessionReferences?: boolean;
  highlightQuery?: string;
  githubReferences?: boolean;
  onRunCommand?: (command: string) => void;
} & Omit<
  React.ComponentProps<"div">,
  "ref" | "className" | "children" | "dangerouslySetInnerHTML"
>;

const FILE_MENU_SELECTOR = "[data-openwork-link-href], [data-openwork-link-chevron], [data-openwork-inline-code-path]";

function occurrenceHref(element: HTMLElement) {
  return element.dataset.openworkInlineCodePath ?? element.dataset.openworkLinkHref ?? element.dataset.openworkLinkChevron ?? "";
}

function occurrenceSelector(element: HTMLElement) {
  if (element.dataset.openworkInlineCodePath !== undefined) return "[data-openwork-inline-code-path]";
  if (element.dataset.openworkLinkChevron !== undefined) return "[data-openwork-link-chevron]";
  return "[data-openwork-link-href]";
}

type LinkMenuState = { id: number } & MarkdownFileMenuState;

type RenderedMarkdown =
  | { kind: "document"; html: string; source: string }
  | { kind: "blocks"; blocks: MarkdownBlockHtml[]; source: string };

type DocumentCardContents = { target: OpenTarget; title: string; excerpt: string };
type DocumentCard = DocumentCardContents & { slot: HTMLElement; href: string };
const MAX_DOCUMENT_LINKS = 3;
const MAX_DOCUMENT_METADATA_BYTES = 64 * 1024;
const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;

function MarkdownBlockInner({
  className,
  text,
  streaming,
  finalAssistantReply = false,
  sessionReferences = false,
  highlightQuery,
  githubReferences = false,
  onRunCommand,
  onRenderedMarkdown,
  ...props
}: MarkdownBlockInnerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const localImageUrls = useRef(new Map<string, Promise<LoadedImage | null>>());
  const localImageReads = useRef<AbortController | null>(null);
  const originals = useRef(new WeakMap<HTMLImageElement, LoadedImage["loadOriginal"]>());
  const codeCopyResetTimers = useRef(new Map<HTMLButtonElement, number>());
  const codeWrapStates = useMemo(() => new Map<number, boolean>(), [text]);
  const { openTargets, sessionFileEvidence, onOpenTarget, client, workspaceId, workspaceRoot, sessionId, offersFileActions, fileActionController } = useOpenTargets();
  const mediaRenderer = useContext(MarkdownMediaContext);
  const collectMedia = mediaRenderer?.collect;
  const [media, setMedia] = useState(NO_MEDIA);
  const targetAt = useCallback((value: string, node: Element, decode = true) => {
    const literal = openTargetFromLocalPath(value, { decode });
    const root = rootRef.current;
    const contextual = literal && root ? contextualizeFileTarget(literal, precedingDirectory(root, node)) : literal;
    if (contextual?.pathHints?.length || !decode) return contextual;
    return openTargetForHref(value, openTargets, workspaceRoot);
  }, [openTargets, workspaceRoot]);
  useEffect(() => () => {
    localImageReads.current?.abort();
    localImageReads.current = null;
    for (const pending of localImageUrls.current.values()) void pending.then((source) => source?.release());
    localImageUrls.current.clear();
  }, [client, workspaceId, workspaceRoot, sessionId]);
  const [linkMenu, setLinkMenu] = useState<LinkMenuState | null>(null);
  useEffect(() => setLinkMenu(null), [client, workspaceId, workspaceRoot]);
  const nextMenuId = useRef(0);
  const menuOwner = offersFileActions ? JSON.stringify([workspaceId, workspaceRoot, sessionId, fileActionController?.runtime.runtimeKey]) : undefined;
  if (linkMenu && linkMenu.owner !== menuOwner) setLinkMenu(null);
  const openLinkMenu = useCallback((target: OpenTarget, element: HTMLElement, reference?: string) => {
    if (target.kind !== "file" || menuOwner === undefined) return;
    const normalized = markdownFileActionTarget(fileActionController, target, reference);
    if (normalized.kind === "unsupported") return;
    const id = ++nextMenuId.current;
    const rect = DOMRect.fromRect(element.getBoundingClientRect());
    const anchor = { getBoundingClientRect: () => rect };
    const selector = occurrenceSelector(element);
    const href = occurrenceHref(element);
    const matches = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>(selector) ?? [])
      .filter((node) => occurrenceHref(node) === href);
    const index = matches().indexOf(element);
    const restoreFocus = () => element.isConnected ? element : matches()[index] ?? rootRef.current ?? false;
    const resolution = normalized.kind === "reference"
      ? fileActionController?.resolveReference(normalized).catch(() => normalized)
      : undefined;
    setLinkMenu({ id, target: normalized, anchor, restoreFocus, resolution, owner: menuOwner });
    if (resolution) void resolution.then((resolved) => {
      if (resolved !== normalized) setLinkMenu((current) => current?.id === id ? { ...current, target: resolved } : current);
    });
  }, [fileActionController, menuOwner]);
  const [imagePreview, setImagePreview] = useState<{ items: MediaViewerItem[]; index: number } | null>(null);
  const tableExpand = useContext(MarkdownTableExpandContext);
  const [expandedTableMarkdown, setExpandedTableMarkdown] = useState<string | null>(null);
  const references = useSessionReferencesMaybe();
  const untrusted = useUntrustedMarkdown();
  const officeVisualReview = useOfficeVisualReview();
  const presentFileLists = useFileListPresenter();
  const presentation = untrusted ? (offersFileActions ? "remote-file-actions" : "remote")
    : !offersFileActions ? "chat" : fileActionController ? "chat-file-actions" : "chat-clientless-file-actions";
  const runCommand = onRunCommand && !untrusted && !streaming ? onRunCommand : null;
  const resolveReference = sessionReferences && !untrusted ? references?.resolve : undefined;
  const streamingRenderer = useMemo(() => createStreamingMarkdownRenderer(presentation, resolveReference), [presentation, resolveReference]);
  const streamedBlocks = useMemo(
    () => (streaming ? streamingRenderer.render(text) : null),
    [streaming, streamingRenderer, text],
  );
  useEffect(() => {
    if (!streaming) streamingRenderer.reset();
  }, [streaming, streamingRenderer]);
  const readyHtml = useMemo(() => streaming ? undefined : readHighlightedMarkdownHtml(text, presentation), [streaming, text, presentation]);
  const syncHtml = useMemo(
    () => (streamedBlocks || readyHtml !== undefined ? "" : renderMarkdownHtml(text, presentation, resolveReference)),
    [streamedBlocks, readyHtml, text, presentation, resolveReference],
  );
  const [highlightedHtml, setHighlightedHtml] = useState<{ text: string; html: string; resolveReference: typeof resolveReference } | null>(null);

  const handleCopy = useCallback(async (button: HTMLButtonElement, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }

    const previousTimer = codeCopyResetTimers.current.get(button);
    if (previousTimer !== undefined) {
      window.clearTimeout(previousTimer);
    }

    setCopyButtonState(button, true);

    const resetTimer = window.setTimeout(() => {
      setCopyButtonState(button, false);
      codeCopyResetTimers.current.delete(button);
    }, CODE_COPY_RESET_DELAY_MS);
    codeCopyResetTimers.current.set(button, resetTimer);
  }, []);

  const syncCodeWrapStates = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;

    for (const [index, codeBlock] of root.querySelectorAll("[data-openwork-code-block]").entries()) {
      const button = codeBlock.querySelector("[data-openwork-code-wrap]");
      if (button instanceof HTMLButtonElement) {
        setCodeWrapButtonState(button, codeWrapStates.get(index) ?? false);
      }
    }
  }, [codeWrapStates]);

  useEffect(() => {
    const timers = codeCopyResetTimers.current;

    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const candidate = useMemo<RenderedMarkdown>(() => {
    if (readyHtml !== undefined) return { kind: "document", html: readyHtml, source: text };
    if (!streaming && highlightedHtml?.text === text && highlightedHtml.resolveReference === resolveReference) return { kind: "document", html: highlightedHtml.html, source: text };
    if (streamedBlocks) return { kind: "blocks", blocks: streamedBlocks, source: text };
    return { kind: "document", html: syncHtml, source: text };
  }, [highlightedHtml, readyHtml, streamedBlocks, streaming, syncHtml, text, resolveReference]);
  const rendered = useSelectionStableValue(rootRef, candidate);
  const renderedSource = onRenderedMarkdown ? rendered.source : null;
  const documentSource = officeVisualReview && finalAssistantReply && !streaming && !untrusted && rendered.kind === "document" ? rendered : null;
  const canOpenDocument = Boolean(fileActionController || onOpenTarget);
  const [documentCards, setDocumentCards] = useState<DocumentCard[]>([]);
  const documentText = documentSource?.source;
  const documentHtml = documentSource?.html;
  const documentReads = useMemo(() => new Map<string, Promise<DocumentCardContents | null>>(), [client, workspaceId, sessionId, documentText]);
  const documentFiles = useRef({ openTargets, sessionFileEvidence });
  const watchDocumentLinks = useRef<(() => void) | null>(null);
  useEffect(() => {
    documentFiles.current = { openTargets, sessionFileEvidence };
    watchDocumentLinks.current?.();
  }, [openTargets, sessionFileEvidence]);
  const attachDocumentCards = useCallback((node: HTMLDivElement) => {
    if (documentText === undefined || documentHtml === undefined || !client || !workspaceId || !canOpenDocument) return;
    setDocumentCards((current) => current.length ? [] : current);
    const thumbnails = new Map<string, Promise<string | null>>();
    const restoreLists = presentFileLists?.(node, (path) => {
      const reference = openTargetFromLocalPath(path);
      const pending = thumbnails.get(path) ?? (reference ? (async () => {
        const found = (await client.resolveArtifacts(workspaceId, [{ ...reference, fileScope: "workspace" }], { search: false })).items
          .find((file) => file.kind === "file" && file.value === path && file.fileScope === "workspace");
        if (!found?.exists || (found.size ?? 0) > MAX_THUMBNAIL_BYTES) return null;
        const file = await client.downloadWorkspaceFile(workspaceId, path, { fileScope: "workspace" });
        return URL.createObjectURL(new Blob([file.data], { type: file.contentType ?? "" }));
      })().catch(() => null) : Promise.resolve(null));
      thumbnails.set(path, pending);
      return pending;
    });
    const detachLists = () => {
      restoreLists?.();
      for (const pending of thumbnails.values()) void pending.then((url) => { if (url) URL.revokeObjectURL(url); });
    };
    const allowed = workspaceDocumentLinks(documentText);
    if (allowed.size === 0 || allowed.size > MAX_DOCUMENT_LINKS) return detachLists;
    const unrecorded = new Set([...node.querySelectorAll<HTMLAnchorElement>("a[data-openwork-link-href]")].filter((link) => (
      allowed.has(occurrenceHref(link)) && !link.querySelector("code, img") && !link.closest("pre, code")
    )).slice(0, MAX_DOCUMENT_LINKS));
    let cancelled = false;
    const replacements = new Map<HTMLElement, HTMLElement>();
    const observers: (() => void)[] = [];
    const showCard = (link: HTMLElement) => {
      const chip = link.parentElement;
      const href = occurrenceHref(link);
      const path = allowed.get(href);
      if (!path || !chip?.querySelector(":scope > button[data-openwork-link-chevron]")) return;
      let pending = documentReads.get(path);
      if (!pending) {
        const reference = openTargetFromLocalPath(path);
        if (!reference) return;
        pending = (async () => {
          const matchesPath = (file: OpenTarget) => file.kind === "file" && file.value === path && file.fileScope === "workspace";
          const known = documentFiles.current.openTargets.find(matchesPath);
          const result = known ?? (await client.resolveArtifacts(workspaceId, [{ ...reference, fileScope: "workspace" }], { search: false })).items.find(matchesPath);
          if (!result?.exists || result.preview !== "markdown") return null;
          const target: OpenTarget = { ...result, name: reference.name, verification: "verified-present" };
          const content = result.size !== undefined && result.size > 0 && result.size <= MAX_DOCUMENT_METADATA_BYTES
            ? await client.readWorkspaceFile(workspaceId, path, { fileScope: "workspace" }).then((file) => file.content.slice(0, MAX_DOCUMENT_METADATA_BYTES)).catch(() => undefined)
            : undefined;
          return { target, title: documentTitle(target.name, content), excerpt: content ? documentExcerpt(content) : "" };
        })().catch(() => null);
        documentReads.set(path, pending);
      }
      void pending.then((contents) => {
        if (!contents || cancelled || !node.contains(link)) return;
        const slot = document.createElement("span");
        chip.replaceWith(slot);
        replacements.set(slot, chip);
        setDocumentCards((current) => [...current, { ...contents, slot, href }]);
      });
    };
    const watchRecorded = () => {
      const evidence = documentFiles.current.sessionFileEvidence;
      const recorded = [...unrecorded].filter((link) => {
        const path = allowed.get(occurrenceHref(link));
        if (!path) return false;
        const absolutePath = workspaceRoot ? `${workspaceRoot.replace(/\/$/, "")}/${path}` : undefined;
        return isDocumentOutputPath(path) || Boolean(evidence?.some((file) => file.kind === "file" && file.fileScope !== "conversation"
          && (file.value === path || file.value === absolutePath)));
      });
      if (!recorded.length) return;
      for (const link of recorded) unrecorded.delete(link);
      observers.push(enhanceNearViewport(recorded, showCard));
    };
    watchDocumentLinks.current = watchRecorded;
    watchRecorded();
    return () => {
      cancelled = true;
      if (watchDocumentLinks.current === watchRecorded) watchDocumentLinks.current = null;
      for (const stopObserving of observers) stopObserving();
      for (const [slot, chip] of replacements) slot.replaceWith(chip);
      detachLists();
    };
  }, [canOpenDocument, client, documentReads, documentText, documentHtml, presentFileLists, workspaceId, workspaceRoot]);
  const attachCards = documentSource ? attachDocumentCards : undefined;
  const setRootRef = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    if (!node || (!onRenderedMarkdown && !attachCards)) return;
    const cleanup = renderedSource !== null ? onRenderedMarkdown?.(node, renderedSource) : undefined;
    const detachCards = attachCards?.(node);
    return () => {
      cleanup?.();
      detachCards?.();
      if (rootRef.current === node) rootRef.current = null;
    };
  }, [renderedSource, onRenderedMarkdown, attachCards]);
  const html = rendered.kind === "document" ? rendered.html : "";
  const stableInnerHtml = useMemo(() => ({ __html: html }), [html]);
  const isEmpty = rendered.kind === "document"
    ? !rendered.html
    : rendered.blocks.every((block) => !block.__html);

  useEffect(() => {
    if (streaming || readyHtml !== undefined || !hasFencedCodeBlock(text)) {
      setHighlightedHtml(null);
      return;
    }
    const root = rootRef.current;
    if (!root || isEmpty || rendered.kind !== "document") return;
    let cancelled = false;
    const stopObserving = enhanceNearViewport([root], () => {
      void renderHighlightedMarkdownHtml(text, presentation, resolveReference).then((html) => {
        if (!cancelled && html.trim()) setHighlightedHtml({ text, html, resolveReference });
      }).catch(() => {
        if (!cancelled) setHighlightedHtml(null);
      });
    });
    return () => {
      cancelled = true;
      stopObserving();
    };
  }, [isEmpty, readyHtml, rendered.kind, streaming, text, presentation, resolveReference]);

  const mermaidDiagrams = useMermaidEnhancer(rootRef, rendered, !streaming);

  useEffect(() => {
    const root = rootRef.current;

    if (!root) {
      return;
    }

    queueMicrotask(() => {
      if (!rootRef.current || rootRef.current !== root) {
        return;
      }

      applyTextHighlights(root, highlightQuery ?? "");
      syncCodeWrapStates();
      syncCodeRunButtons(root, runCommand !== null);
    });
  }, [highlightQuery, rendered, runCommand, syncCodeWrapStates]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !githubReferences) return;
    decorateGitHubReferences(root);
  }, [githubReferences, rendered]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !collectMedia) return;
    const found = new Map<string, MarkdownMedia>();
    for (const { href, anchor, name, kind } of collectMedia(root)) {
      const target = /^https?:/i.test(href) ? null : targetAt(href, anchor);
      const key = target ? JSON.stringify([target.value, target.pathHints]) : href;
      if (!found.has(key)) found.set(key, { key, href, name, target, kind });
    }
    const next = [...found.values()];
    setMedia((current) => current.length === next.length && current.every((item, index) => item.key === next[index]?.key) ? current : next);
  }, [collectMedia, targetAt, rendered]);

  const loadLocalImage = useCallback(async (href: string, node: Element, decode: boolean, signal: AbortSignal) => {
    const literal = openTargetFromLocalPath(href, { decode })?.value;
    if (literal && sessionId && isElectronRuntime()) {
      const saved = await desktopBridge.computerChatImage({ sessionId, path: literal }).catch(() => null);
      signal.throwIfAborted();
      if (saved) {
        const url = URL.createObjectURL(new Blob([saved.data], { type: saved.contentType }));
        return { url, release: () => URL.revokeObjectURL(url) };
      }
    }
    const target = targetAt(href, node, decode);
    if (!client || !workspaceId || !target) return null;
    const plan = await planFileOpen(target, {
      origin: "remote", workspaceRoot, canOpenLocally: false, sessionTargets: sessionFileEvidence,
      findInWorkspace: (lookup, options) => resolveCollectibleOpenTarget(client, workspaceId, lookup, sessionId, options),
    });
    if (plan.kind !== "workspace") return null;
    signal.throwIfAborted();
    if (mediaRenderer?.preview) {
      return mediaRenderer.preview(client, workspaceId, sessionId, plan.target, signal, node.closest("[data-openwork-image]") ?? node);
    }
    const result = await client.downloadWorkspaceFile(workspaceId, plan.target.value, { sessionId, fileScope: plan.target.fileScope, signal });
    signal.throwIfAborted();
    const type = result.contentType && result.contentType !== "application/octet-stream" ? result.contentType : "";
    const url = URL.createObjectURL(new Blob([result.data], { type }));
    return { url, release: () => URL.revokeObjectURL(url) };
  }, [client, workspaceId, workspaceRoot, sessionId, sessionFileEvidence, targetAt, mediaRenderer]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const image of root.querySelectorAll("img[data-openwork-image-path]")) {
      if (!(image instanceof HTMLImageElement) || image.dataset.openworkImageState) continue;
      image.dataset.openworkImageState = "loading";
      const href = image.dataset.openworkImagePath ?? "";
      const decode = image.dataset.openworkPathDecode === "true";
      const key = `${decode}:${href}`;
      let pending = localImageUrls.current.get(key);
      if (!pending) {
        localImageReads.current ??= new AbortController();
        pending = loadLocalImage(href, image, decode, localImageReads.current.signal).catch(() => null);
        localImageUrls.current.set(key, pending);
      }
      const cache = localImageUrls.current;
      void pending.then((source) => {
        if (!source) { if (cache.get(key) === pending) cache.delete(key); return; }
        if (!image.isConnected || cache.get(key) !== pending) return;
        image.addEventListener("load", () => {
          const box = image.closest("[data-openwork-image]");
          const preview = image.closest("[data-openwork-image-preview]");
          if (box && preview) box.replaceWith(preview);
        }, { once: true });
        originals.current.set(image, source.loadOriginal);
        image.src = source.url;
      });
    }
  }, [loadLocalImage, rendered]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const sync = () => syncMarkdownImagePreviews(root);

    sync();

    const handleLoad = (event: Event) => {
      if (event.target instanceof HTMLImageElement) sync();
    };

    const handleImageError = (event: Event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || !image.parentElement?.hasAttribute("data-openwork-image-preview")) return;
      const box = image.closest("[data-openwork-image]");
      const fallback = box?.querySelector(":scope > [data-openwork-image-fallback]");
      if (!box || !root.contains(box) || !(fallback instanceof HTMLElement)) return;
      box.replaceWith(...Array.from(fallback.childNodes));
    };

    const handleSessionReference = (event: MouseEvent) => {
      if (!sessionReferences || !(event.target instanceof Element)) return false;
      const link = event.target.closest("a[data-openwork-session-reference]");
      if (!(link instanceof HTMLAnchorElement) || !root.contains(link)) return false;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "mousedown" && (event.button === 0 || event.button === 1)) {
        const destination = link.dataset.openworkSessionReference ?? "";
        const reference = resolveReference?.(destination);
        if (reference && link.getAttribute("href") === destination) references?.openReference(reference);
      }
      return true;
    };
    const handleAuxClick = (event: MouseEvent) => { handleSessionReference(event); };
    const handleMouseDown = (event: MouseEvent) => { if (event.button === 1) handleSessionReference(event); };
    const handleClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || handleSessionReference(event)) return;

      const tableExpandButton = event.target.closest("[data-openwork-table-expand]");
      if (tableExpandButton instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();
        if (!tableExpand) return;
        setExpandedTableMarkdown(tableExpandButton.dataset.openworkTableExpand || null);
        return;
      }

      const copyButton = event.target.closest("[data-openwork-code-copy]");
      if (copyButton instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();

        const codeBlock = copyButton.closest("[data-openwork-code-block]");
        const code = codeBlock?.querySelector("code");
        void handleCopy(copyButton, code?.textContent ?? "");
        return;
      }

      const runButton = event.target.closest("[data-openwork-code-run-button]");
      if (runButton instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();
        const command = runButton.closest("[data-openwork-code-block]")?.getAttribute("data-openwork-code-run");
        if (!command || !runCommand || runButton.disabled) return;
        runCommand(command);
        runButton.disabled = true;
        const label = runButton.querySelector("[data-openwork-code-run-label]");
        if (label) label.textContent = "Sent";
        window.setTimeout(() => {
          runButton.disabled = false;
          if (label) label.textContent = "Run";
        }, CODE_RUN_RESET_DELAY_MS);
        return;
      }

      const quoteCopyButton = event.target.closest("[data-openwork-quote-copy]");
      if (quoteCopyButton instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();
        void handleCopy(quoteCopyButton, quoteCopyButton.dataset.openworkQuoteCopy ?? "");
        return;
      }

      const inlineCodePath = event.target.closest("[data-openwork-inline-code-path]");
      if (inlineCodePath instanceof HTMLElement) {
        event.preventDefault();
        event.stopPropagation();
        const href = occurrenceHref(inlineCodePath);
        const decode = inlineCodePath.dataset.openworkPathDecode === "true";
        const target = targetAt(href, inlineCodePath, decode);
        if (target && offersFileActions && !fileActionController) openLinkMenu(target, inlineCodePath, openTargetFromLocalPath(href, { decode })?.value);
        else if (target) onOpenTarget?.(target);
        return;
      }

      const wrapButton = event.target.closest("[data-openwork-code-wrap]");
      if (wrapButton instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();

        const codeBlock = wrapButton.closest("[data-openwork-code-block]");
        const codeBlocks = Array.from(root.querySelectorAll("[data-openwork-code-block]"));
        const index = codeBlock ? codeBlocks.indexOf(codeBlock) : -1;
        if (index >= 0) {
          const wrapped = !(codeWrapStates.get(index) ?? false);
          codeWrapStates.set(index, wrapped);
          setCodeWrapButtonState(wrapButton, wrapped);
        }
        return;
      }

      const chevron = event.target.closest("[data-openwork-link-chevron]");
      if (chevron instanceof HTMLElement) {
        event.preventDefault();
        event.stopPropagation();
        const href = chevron.dataset.openworkLinkChevron ?? "";
        const target = targetAt(href, chevron);
        if (target) openLinkMenu(target, chevron, openTargetFromLocalPath(href, { decode: true })?.value);
        return;
      }

      const link = event.target.closest("a[data-openwork-link-href]");
      if (link instanceof HTMLAnchorElement) {
        const href = link.dataset.openworkLinkHref ?? link.getAttribute("href") ?? "";
        const target = targetAt(href, link);

        if (target?.kind === "file" && offersFileActions && !fileActionController) {
          event.preventDefault();
          event.stopPropagation();
          openLinkMenu(target, link, openTargetFromLocalPath(href, { decode: true })?.value);
          return;
        }
        if (target && onOpenTarget) {
          event.preventDefault();
          onOpenTarget(target);
          return;
        }
      }

      const webLink = event.target.closest("a[href]");
      const webTarget = webLink instanceof HTMLAnchorElement ? openTargetFromUrl(webLink.getAttribute("href") ?? "") : null;
      if (webTarget && onOpenTarget) {
        event.preventDefault();
        onOpenTarget(webTarget);
        return;
      }

      const preview = event.target.closest("[data-openwork-image-preview]");
      if (!(preview instanceof HTMLElement)) return;

      event.preventDefault();
      event.stopPropagation();
      const image = preview.querySelector("img");
      if (!(image instanceof HTMLImageElement) || !image.src) return;
      preview.focus();
      const images = [...root.querySelectorAll<HTMLImageElement>("[data-openwork-image-preview] img")].filter((item) => item.src && !item.closest("[hidden]"));
      setImagePreview({
        items: images.map((item, index) => ({ key: String(index), name: item.alt || "Image", url: item.src, loadOriginal: originals.current.get(item), kind: "image", file: markdownFileName(item.dataset.openworkImagePath ?? "") || undefined })),
        index: images.indexOf(image),
      });
    };

    const handleContextMenu = (event: MouseEvent | KeyboardEvent) => {
      if (!(event.target instanceof Element) || (!onOpenTarget && !offersFileActions)) return;
      const link = event.target.closest(FILE_MENU_SELECTOR);
      if (!(link instanceof HTMLElement)) return;
      const href = occurrenceHref(link);
      const decode = link.dataset.openworkInlineCodePath === undefined || link.dataset.openworkPathDecode === "true";
      const target = targetAt(href, link, decode);
      if (target?.kind !== "file") return;
      event.preventDefault();
      event.stopPropagation();
      openLinkMenu(target, link, openTargetFromLocalPath(href, { decode })?.value);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (offersFileActions && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
        handleContextMenu(event);
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-openwork-inline-code-path]")) return;

      event.preventDefault();
      event.stopPropagation();
      const href = occurrenceHref(event.target);
      const decode = event.target.dataset.openworkPathDecode === "true";
      const target = targetAt(href, event.target, decode);
      if (target && offersFileActions && !fileActionController) openLinkMenu(target, event.target, openTargetFromLocalPath(href, { decode })?.value);
      else if (target) onOpenTarget?.(target);
    };

    root.addEventListener("load", handleLoad, true);
    root.addEventListener("error", handleImageError, true);
    root.addEventListener("click", handleClick);
    root.addEventListener("auxclick", handleAuxClick);
    root.addEventListener("mousedown", handleMouseDown);
    root.addEventListener("contextmenu", handleContextMenu);
    root.addEventListener("keydown", handleKeyDown);

    if (globalThis.ResizeObserver === undefined) {
      return () => {
        root.removeEventListener("load", handleLoad, true);
        root.removeEventListener("error", handleImageError, true);
        root.removeEventListener("click", handleClick);
        root.removeEventListener("auxclick", handleAuxClick);
        root.removeEventListener("mousedown", handleMouseDown);
        root.removeEventListener("contextmenu", handleContextMenu);
        root.removeEventListener("keydown", handleKeyDown);
      };
    }

    const observer = new ResizeObserver(sync);
    observer.observe(root);

    return () => {
      observer.disconnect();
      root.removeEventListener("load", handleLoad, true);
      root.removeEventListener("error", handleImageError, true);
      root.removeEventListener("click", handleClick);
      root.removeEventListener("auxclick", handleAuxClick);
      root.removeEventListener("mousedown", handleMouseDown);
      root.removeEventListener("contextmenu", handleContextMenu);
      root.removeEventListener("keydown", handleKeyDown);
    };
  }, [codeWrapStates, fileActionController, handleCopy, onOpenTarget, openLinkMenu, targetAt, rendered, references, resolveReference, sessionReferences, runCommand, tableExpand, offersFileActions]);

  if (isEmpty) {
    return null;
  }

  const rootClassName = cn(
    "markdown-content max-w-none select-text text-foreground",
    !tableExpand && "[&_[data-openwork-table-expand]]:hidden",
    className,
  );

  return (
    <>
      {rendered.kind === "blocks" ? (
        <div key="blocks" ref={setRootRef} className={rootClassName} tabIndex={offersFileActions ? -1 : undefined} {...props}>
          {rendered.blocks.map((block, index) => (
            block.__html ? <div key={index} dangerouslySetInnerHTML={block} /> : null
          ))}
        </div>
      ) : (
        <div
          key="document"
          ref={setRootRef}
          className={rootClassName}
          dangerouslySetInnerHTML={stableInnerHtml}
          tabIndex={offersFileActions ? -1 : undefined}
          {...props}
        />
      )}
      {!streaming && media.length > 0 ? mediaRenderer?.render?.(media) : null}
      {documentSource && documentCards.length > 0 ? (
        <PublicPart path="chat.message.documents" value={{ count: documentCards.length }}>
          {documentCards.map(({ slot, target, href, title, excerpt }, index) => createPortal(
            <PublicPart path="chat.message.documents.card" value={{ Icon: FileText, hasExcerpt: Boolean(excerpt) }}>
              {({ Icon }) => (
                <span data-openwork-document-path={target.value} data-openwork-link-href={href}
                  className="my-2 flex w-full min-w-0 max-w-xl items-start gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
                  <Icon aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 wrap-anywhere text-sm font-medium text-foreground">{title}</span>
                    {excerpt ? <span className="mt-0.5 line-clamp-2 wrap-anywhere text-xs text-muted-foreground">{excerpt}</span> : null}
                  </span>
                  <PublicPart path="chat.message.documents.card.open" value={{ label: "Open" }}>
                    {({ label }) => (
                      <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={`${label} ${title}`} onClick={() => {
                        if (fileActionController) void fileActionController.execute(fileActionController.normalizeTarget(target), { kind: "preview" });
                        else onOpenTarget?.(target, { intent: "preview" });
                      }}>
                        {label}
                      </Button>
                    )}
                  </PublicPart>
                </span>
              )}
            </PublicPart>, slot, index,
          ))}
        </PublicPart>
      ) : null}
      {linkMenu && linkMenu.owner === menuOwner ? (
        <LinkActionMenu key={linkMenu.id} menu={linkMenu} controller={fileActionController}
          onClose={() => setLinkMenu((current) => current?.id === linkMenu.id ? null : current)} />
      ) : null}
      <MermaidZoomPortals diagrams={mermaidDiagrams} />
      <Dialog
        open={expandedTableMarkdown !== null}
        onOpenChange={(open) => {
          if (!open) setExpandedTableMarkdown(null);
        }}
      >
        <DialogContent className="block max-h-[90vh] overflow-auto pt-14 lg:w-[min(96vw,1400px)] lg:max-w-[min(96vw,1400px)] lg:rounded-3xl">
          <DialogTitle className="sr-only">Table</DialogTitle>
          {expandedTableMarkdown ? (
            <MarkdownMediaLinksOnly>
              <MarkdownBlock
                text={expandedTableMarkdown}
                sessionReferences={sessionReferences}
                githubReferences={githubReferences}
                className="text-sm [&_[data-openwork-table-expand]]:hidden [&_[data-openwork-table]]:mt-0 [&_[data-openwork-table]]:mb-0 [&_[data-openwork-table-scroll]]:overflow-visible"
              />
            </MarkdownMediaLinksOnly>
          ) : null}
        </DialogContent>
      </Dialog>
      <MediaViewer
        items={imagePreview?.items ?? []}
        index={imagePreview?.index ?? null}
        onIndexChange={(index) => setImagePreview((current) => current && index !== null ? { ...current, index } : null)}
      />
    </>
  );
}

export const MarkdownBlock = memo(MarkdownBlockInner);
MarkdownBlock.displayName = "MarkdownBlock";
