"use client";

import type { XlsxWorkbook } from "@openwork/workbook";
import { Menu } from "@base-ui/react/menu";
import { Check, Copy, Download, Ellipsis, ExternalLink, Link, Maximize2, Minimize2, Share, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  downloadArtifactFile,
  fetchArtifactFileUrl,
  useArtifactFileBytes,
  useArtifactFileUrl,
  useArtifactHost,
  useArtifactImageUrl,
  useArtifactPreview,
  useArtifactPreviewPage,
  useArtifactTitle,
  type ArtifactHostAdapter,
} from "./adapter";
import { OfficeVisualPreview } from "./office-visual-preview";
import { artifactKind, extensionOf, openworkAppId, visualOfficeKind, tabType, type ArtifactItem, type ArtifactKind, type ArtifactPreviewManifest } from "./artifact";
import { ArtifactIcon } from "./artifact-card";
import { ArtifactMarkdown } from "./markdown";
import { OpenWorkApp } from "./openwork-app";
import { uiText } from "./ui-text";

const officeReader = () => import("@openwork/workbook");

function useJustUpdated(version: number | undefined) {
  const [first] = useState(version);
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    if (version === undefined || version === first) return;
    setUpdated(true);
    const timer = setTimeout(() => setUpdated(false), 4_000);
    return () => clearTimeout(timer);
  }, [version, first]);
  return updated;
}

const iconButton =
  "grid size-8 shrink-0 place-items-center rounded-full text-[var(--oa-muted)] transition-colors duration-150 hover:bg-[var(--oa-chip)] hover:text-[var(--oa-text)] focus-visible:outline-none focus-visible:shadow-[var(--oa-focus)] data-[popup-open]:bg-[var(--oa-chip)] data-[popup-open]:text-[var(--oa-text)]";
const itemClass =
  "flex h-9 w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] leading-[18px] text-[var(--oa-text)] outline-none select-none data-[highlighted]:bg-[var(--oa-chip)]";

export type ArtifactViewAction = { id: "open-tab" | "download" | "copy-link" | "share"; label: string; run: () => Promise<void> };

/** Everything a host needs to draw its own header around ArtifactView's file or OpenWork App reader. */
export type ArtifactViewChrome = { title: string; kind: ArtifactKind; justUpdated: boolean; actions: readonly ArtifactViewAction[] };

function useArtifactActions(file: ArtifactItem, title: string): ArtifactViewAction[] {
  const host = useArtifactHost();
  const kind = artifactKind(file);
  const shareUrl = host.copyLinkFor ? host.copyLinkFor(file) : null;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const actions: ArtifactViewAction[] = [];
  if (kind === "html" || (TAB_KINDS.has(kind) && Boolean(tabType(file.name)))) {
    actions.push({ id: "open-tab", label: uiText("Open in new tab"), run: () => openInNewTab(host, file, title) });
  }
  if (kind !== "app") actions.push({ id: "download", label: uiText("Download"), run: () => downloadArtifactFile(host, file) });
  if (shareUrl) actions.push({ id: "copy-link", label: uiText("Copy link"), run: async () => { await navigator.clipboard?.writeText(shareUrl); } });
  if (canShare && kind !== "app") {
    actions.push({
      id: "share",
      label: uiText("Share"),
      run: async () => {
        try {
          const blob = await host.fetchFileBlob(file.id);
          const shared = new File([blob], file.name, { type: file.mediaType });
          if (navigator.canShare?.({ files: [shared] })) await navigator.share({ files: [shared], title });
          else if (shareUrl) await navigator.share({ title, url: shareUrl });
        } catch {
        }
      },
    });
  }
  return actions;
}

/**
 * Full artifact preview panel: minimal header (icon, title, More menu, Close) plus the file or OpenWork App reader.
 * With `renderChrome` the host draws the header instead, from the title and actions it is given.
 */
export function ArtifactView({
  file,
  onClose,
  expanded = false,
  onExpand,
  renderChrome,
}: {
  file: ArtifactItem;
  onClose: () => void;
  expanded?: boolean;
  onExpand?: () => void;
  renderChrome?: (chrome: ArtifactViewChrome) => ReactNode;
}) {
  const host = useArtifactHost();
  const justUpdated = useJustUpdated(file.updatedAt);
  const kind = visualOfficeKind(file, host.officeVisualReview) ?? artifactKind(file);
  const title = useArtifactTitle(file);
  const actions = useArtifactActions(file, title);
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--oa-bg)]"
      data-artifact-view={file.id}
      {...(host.workbotCompat ? { "data-workbot-artifact": file.id } : {})}
    >
      {renderChrome ? renderChrome({ title, kind, justUpdated, actions }) : <header
        className="flex h-14 shrink-0 items-center gap-2.5 pl-4 pr-2.5"
        data-artifact-header=""
        {...(host.workbotCompat ? { "data-workbot-artifact-header": "" } : {})}
      >
        <ArtifactIcon kind={kind} size={24} workbotCompat={host.workbotCompat} />
        <h2 className="min-w-0 truncate text-[15px] font-semibold leading-5 tracking-[-0.01em] text-[var(--oa-text)]" title={file.name}>{title}</h2>
        <span className="min-w-0 flex-1" aria-live="polite">
          {justUpdated ? <span className="oa-subtitle-enter inline-block whitespace-nowrap text-[12px] leading-4 text-[var(--oa-muted)]">{uiText("Updated just now")}</span> : null}
        </span>
        <ArtifactMenu actions={actions} expanded={expanded} onExpand={onExpand} />
        <button type="button" onClick={onClose} aria-label={uiText("Close")} title={uiText("Close")} className={iconButton}>
          <X size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </header>}
      <div className={`min-h-0 flex-1 bg-[var(--oa-tray)] ${kind === "html" || kind === "app" ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}>
        <FilePreview key={file.id} file={file} />
      </div>
    </div>
  );
}

const TAB_KINDS: ReadonlySet<ArtifactKind> = new Set(["html", "pdf", "image", "video", "audio"]);

async function openInNewTab(host: ArtifactHostAdapter, file: ArtifactItem, title: string) {
  const tab = window.open("", "_blank");
  if (!tab) return;
  tab.document.title = title;
  try {
    const kind = artifactKind(file);
    if (kind !== "html") {
      const type = tabType(file.name);
      if (!type) throw new Error("No safe way to show this file in a tab.");
      const url = await fetchArtifactFileUrl(host, file.id, false, type);
      tab.opener = null;
      tab.location.replace(url);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return;
    }
    const url = await fetchArtifactFileUrl(host, file.id);
    const html = await (await fetch(url)).text();
    URL.revokeObjectURL(url);
    const doc = tab.document;
    doc.body.style.margin = "0";
    const frame = doc.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = title;
    frame.style.cssText = "border:0;display:block;width:100vw;height:100vh";
    frame.srcdoc = html;
    doc.body.append(frame);
    tab.opener = null;
  } catch {
    tab.close();
  }
}

const ACTION_ICONS = { "open-tab": ExternalLink, download: Download, "copy-link": Link, share: Share } as const;

function ArtifactMenu({ actions, expanded, onExpand }: { actions: readonly ArtifactViewAction[]; expanded: boolean; onExpand?: () => void }) {
  const host = useArtifactHost();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  if (!onExpand && actions.length === 0) return null;

  return (
    <Menu.Root open={open} onOpenChange={(next) => { setOpen(next); if (!next) setCopied(false); }}>
      <Menu.Trigger aria-label={uiText("More")} title={uiText("More")} className={iconButton}>
        <Ellipsis size={16} strokeWidth={1.75} aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={6} collisionPadding={12} className="z-[60]">
          <Menu.Popup
            className={`${host.menuPopupClassName ?? ""} flex max-h-[var(--available-height)] w-[min(15rem,calc(100vw-24px))] flex-col overflow-y-auto rounded-xl bg-[var(--oa-surface)] p-1.5 text-[var(--oa-text)] shadow-[var(--oa-panel-shadow)] focus-visible:outline-none`}
          >
            {onExpand ? (
              <>
                <Menu.Item className={itemClass} onClick={onExpand}>
                  {expanded ? <Minimize2 size={16} strokeWidth={1.5} aria-hidden className="text-[var(--oa-muted)]" /> : <Maximize2 size={16} strokeWidth={1.5} aria-hidden className="text-[var(--oa-muted)]" />}
                  {expanded ? uiText("Show the chat") : uiText("Expand")}
                </Menu.Item>
                {actions.length ? <Menu.Separator className="mx-1 my-1 h-px bg-[var(--oa-hairline)]" /> : null}
              </>
            ) : null}
            {actions.map((action) => {
              const Icon = action.id === "copy-link" && copied ? Check : ACTION_ICONS[action.id];
              const copy = action.id === "copy-link";
              return (
                <Menu.Item
                  key={action.id}
                  className={itemClass}
                  closeOnClick={!copy}
                  onClick={() => {
                    void action.run().then(() => {
                      if (!copy) return;
                      setCopied(true);
                      setTimeout(() => { setOpen(false); setCopied(false); }, 900);
                    });
                  }}
                >
                  <Icon size={16} strokeWidth={1.5} aria-hidden className="text-[var(--oa-muted)]" />
                  {copy && copied ? uiText("Link copied") : action.label}
                </Menu.Item>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function VisualOfficeFile({ file, fallback }: { file: ArtifactItem; fallback: ReactNode }) {
  const { onOfficeVisualReview } = useArtifactHost();
  const query = useArtifactFileBytes(file.id, file.updatedAt);
  const bytes = useMemo(() => query.data ? new Uint8Array(query.data).buffer : null, [query.data]);
  const reportPreview = useCallback((node: HTMLDivElement | null) => {
    if (node) onOfficeVisualReview?.();
  }, [onOfficeVisualReview]);
  if (query.isError) return fallback;
  if (!bytes) return <Loading />;
  return (
    <div className="h-full" ref={reportPreview}>
      <OfficeVisualPreview bytes={bytes} filename={file.name} fallback={fallback} />
    </div>
  );
}

function FilePreview({ file }: { file: ArtifactItem }) {
  const host = useArtifactHost();
  const visualKind = visualOfficeKind(file, host.officeVisualReview);
  if (visualKind) {
    const fallback = visualKind === "sheet"
      ? <BytesPreview file={file} kind="sheet" />
      : <OfficePreview file={file} kind={visualKind} />;
    return <VisualOfficeFile key={file.updatedAt} file={file} fallback={fallback} />;
  }
  const kind = artifactKind(file);
  if (kind === "app") return <OpenWorkApp appId={openworkAppId(file) ?? ""} title={file.name} />;
  if (kind === "image") return <ImagePreview file={file} />;
  if (kind === "pdf") return <PdfPreview file={file} />;
  if (kind === "video" || kind === "audio") return <MediaPreview file={file} kind={kind} />;
  if (kind === "slides" || kind === "document") return <OfficePreview file={file} kind={kind} />;
  if (kind === "other") return <NoPreview file={file} />;
  return <BytesPreview file={file} kind={kind} />;
}

function Loading() {
  return (
    <div className="flex flex-col gap-3 p-6" aria-busy="true">
      <span className="aspect-video w-full rounded-xl bg-[var(--oa-chip)]" />
      <span className="h-3 w-2/3 rounded bg-[var(--oa-chip)]" />
    </div>
  );
}

function NoPreview({ file, reason }: { file: ArtifactItem; reason?: string }) {
  const host = useArtifactHost();
  const kind = artifactKind(file);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <ArtifactIcon kind={kind} size={40} workbotCompat={host.workbotCompat} />
      <p className="text-[13px] leading-5 text-[var(--oa-muted)]">{reason ?? uiText("This kind of file can't be shown here.")}</p>
      <button
        type="button"
        onClick={() => void downloadArtifactFile(host, file)}
        className="rounded-full bg-[var(--oa-ink)] px-4 py-2 text-[13px] font-medium text-[var(--oa-on-ink)] focus-visible:outline-none focus-visible:shadow-[var(--oa-focus)]"
      >
        {uiText("Download")}
      </button>
    </div>
  );
}

function ImagePreview({ file }: { file: ArtifactItem }) {
  const host = useArtifactHost();
  const url = useArtifactImageUrl(file.id, file.updatedAt);
  if (!url) return <Loading />;
  return (
    <div
      className="flex h-full min-h-0 items-center justify-center p-6"
      data-artifact-image-preview=""
      {...(host.workbotCompat ? { "data-workbot-image-preview": "" } : {})}
    >
      <img src={url} alt={file.name} className="block h-auto max-h-full w-auto max-w-full rounded-lg object-contain shadow-[var(--oa-card-shadow)]" />
    </div>
  );
}

function PdfFrame({ url, title }: { url: string; title: string }) {
  return <iframe src={`${url}#toolbar=0&navpanes=0&view=FitH`} title={title} className="block h-full min-h-[70vh] w-full border-0 bg-[var(--oa-bg)]" />;
}

function PdfPreview({ file }: { file: ArtifactItem }) {
  const preview = useArtifactPreview(file.id, file.updatedAt);
  const url = useArtifactFileUrl(preview.isSuccess && !preview.data ? file.id : null, file.updatedAt, "application/pdf");
  if (preview.data) return <Pages file={file} preview={preview.data} kind="document" />;
  if (url.isError) return <NoPreview file={file} reason={uiText("This file couldn't load.")} />;
  if (!url.data) return <Loading />;
  return <PdfFrame url={url.data} title={file.name} />;
}

function MediaPreview({ file, kind }: { file: ArtifactItem; kind: "video" | "audio" }) {
  const url = useArtifactFileUrl(file.id, file.updatedAt);
  if (url.isError) return <NoPreview file={file} reason={uiText("This file couldn't load.")} />;
  if (!url.data) return <Loading />;
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      {kind === "video" ? <video src={url.data} controls className="max-h-full w-full rounded-lg bg-black" /> : <audio src={url.data} controls className="w-full" />}
    </div>
  );
}

function OfficePreview({ file, kind }: { file: ArtifactItem; kind: "slides" | "document" }) {
  const preview = useArtifactPreview(file.id, file.updatedAt);
  const bytes = useArtifactFileBytes(preview.isSuccess && !preview.data ? file.id : null, file.updatedAt);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!bytes.data) return;
    let cancelled = false;
    const data = bytes.data;
    officeReader()
      .then(({ extractOfficeText }) => extractOfficeText(kind === "slides" ? "pptx" : "docx", data))
      .then((value) => { if (!cancelled) setText(value); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
    };
  }, [bytes.data, kind]);
  if (preview.data) return <Pages file={file} preview={preview.data} kind={kind} />;
  if (failed || bytes.isError) return <NoPreview file={file} reason={uiText("This file is too large to show here.")} />;
  if (text === null) return <Loading />;
  return kind === "slides" ? <SlidesOutline text={text} /> : <DocumentText text={text} />;
}

function Pages({ file, preview, kind }: { file: ArtifactItem; preview: ArtifactPreviewManifest; kind: "slides" | "document" }) {
  return (
    <ol className={`mx-auto flex flex-col gap-5 px-6 py-6 ${kind === "document" ? "max-w-[720px]" : ""}`} aria-label={uiText(kind === "slides" ? "{name}, {count} slides" : "{name}, {count} pages", { name: file.name, count: preview.pages })}>
      {Array.from({ length: preview.pages }, (_, index) => (
        <li key={index} className="flex flex-col gap-2">
          <PageImage fileId={file.id} page={index + 1} version={file.updatedAt} ratio={`${preview.width} / ${preview.height}`} />
          {preview.pages > 1 ? <span className="pl-0.5 text-[11.5px] tabular-nums leading-4 text-[var(--oa-faint)]">{index + 1}</span> : null}
        </li>
      ))}
    </ol>
  );
}

function PageImage({ fileId, page, version, ratio }: { fileId: string; page: number; version?: number; ratio: string }) {
  const url = useArtifactPreviewPage(fileId, page, version);
  return (
    <div className="overflow-hidden rounded-[10px] bg-[var(--oa-surface)] shadow-[var(--oa-page-shadow)]" style={{ aspectRatio: ratio }}>
      {url.data ? (
        <img src={url.data} alt={uiText("Page {number}", { number: page })} className="oa-fade-in block h-full w-full object-contain" />
      ) : (
        <span className="block h-full w-full animate-pulse bg-[var(--oa-chip)] motion-reduce:animate-none" />
      )}
    </div>
  );
}

function slidesFrom(text: string) {
  return text
    .split(/^\[(ppt\/[^\]]+)\]\n/m)
    .reduce<Array<{ part: string; body: string }>>((slides, chunk, index, parts) => {
      if (index % 2 === 1 && /ppt\/slides\/slide\d+\.xml/.test(chunk)) slides.push({ part: chunk, body: (parts[index + 1] ?? "").trim() });
      return slides;
    }, []);
}

function SlidesOutline({ text }: { text: string }) {
  const slides = useMemo(() => slidesFrom(text), [text]);
  if (slides.length === 0) return <DocumentText text={text} />;
  return (
    <ol className="flex flex-col gap-4 p-6">
      {slides.map((slide, index) => {
        const [title = "", ...lines] = slide.body.split("\n").map((line) => line.trim()).filter(Boolean);
        return (
          <li key={slide.part} className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium tabular-nums text-[var(--oa-faint)]">{index + 1}</span>
            <div className="flex aspect-video flex-col gap-2 overflow-hidden rounded-xl bg-[var(--oa-surface)] p-[6%] shadow-[var(--oa-card-shadow)]">
              <p className="text-[17px] font-semibold leading-6 tracking-[-0.01em] text-[var(--oa-text)]">{title}</p>
              <ul className="flex flex-col gap-1">
                {lines.slice(0, 8).map((line, lineIndex) => (
                  <li key={lineIndex} className="text-[13px] leading-5 text-[var(--oa-muted)]">{line}</li>
                ))}
              </ul>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function DocumentText({ text }: { text: string }) {
  const body = text.replace(/^\[[^\]]+\]\n/gm, "");
  return (
    <div className="mx-auto max-w-[680px] whitespace-pre-wrap p-8 text-[14px] leading-6 text-[var(--oa-text)]">{body}</div>
  );
}

function BytesPreview({ file, kind }: { file: ArtifactItem; kind: Exclude<ArtifactKind, "image" | "pdf" | "video" | "audio" | "slides" | "document" | "app" | "other"> }) {
  const host = useArtifactHost();
  const bytes = useArtifactFileBytes(file.id, file.updatedAt);
  if (bytes.isError) return <NoPreview file={file} reason={uiText("This file couldn't load.")} />;
  if (!bytes.data) return <Loading />;
  if (kind === "sheet") return <SheetPreview file={file} bytes={bytes.data} />;
  const text = new TextDecoder().decode(bytes.data.subarray(0, 2_000_000));
  if (kind === "markdown") {
    const body = host.renderMarkdown ? host.renderMarkdown(text) : <ArtifactMarkdown text={text} />;
    if (host.officeVisualReview === true) return <MarkdownDocument key={file.updatedAt} empty={!text.trim()}>{body}</MarkdownDocument>;
    return <div className="mx-auto max-w-[680px] p-8">{body}</div>;
  }
  if (kind === "csv") return <Grid rows={parseDelimited(text, extensionOf(file.name) === "tsv" ? "\t" : ",")} />;
  if (kind === "html") return <iframe srcDoc={text} sandbox="allow-scripts" title={file.name} className="block min-h-0 w-full flex-1 border-0 bg-white" />;
  return <pre className="whitespace-pre-wrap break-words p-6 font-mono text-[12px] leading-5 text-[var(--oa-text)]">{text}</pre>;
}

function MarkdownDocument({ children, empty }: { children: ReactNode; empty: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  const [copyStatus, setCopyStatus] = useState("");

  async function copyText() {
    const text = content.current?.innerText;
    if (!text?.trim()) {
      setCopyStatus(uiText("No text to copy"));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(uiText("Text copied"));
    } catch {
      setCopyStatus(uiText("Couldn't copy text. Select the text to copy it instead."));
    }
  }

  return (
    <article className="oa-markdown-document">
      {empty ? <p className="text-[var(--oa-muted)]">{uiText("This document is empty.")}</p> : (
        <>
          <div className="oa-markdown-toolbar">
            <button type="button" className="oa-markdown-copy" onClick={() => void copyText()}>
              <Copy size={16} strokeWidth={1.5} aria-hidden />
              {uiText("Copy text")}
            </button>
            <span role="status">{copyStatus}</span>
          </div>
          <div className="oa-markdown-content" ref={content}>{children}</div>
        </>
      )}
    </article>
  );
}

function SheetPreview({ file, bytes }: { file: ArtifactItem; bytes: Uint8Array }) {
  const [workbook, setWorkbook] = useState<XlsxWorkbook | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    officeReader()
      .then(({ openXlsxWorkbook }) => openXlsxWorkbook(bytes))
      .then((value) => { if (!cancelled) setWorkbook(value); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
    };
  }, [bytes]);
  const visible = useMemo(() => workbook?.sheets.filter((sheet) => !sheet.hidden) ?? [], [workbook]);
  useEffect(() => {
    const sheet = visible[sheetIndex];
    if (!workbook || !sheet) return;
    let cancelled = false;
    setRows(null);
    Promise.all([workbook.readSheet(sheet), officeReader()])
      .then(([data, { sheetGridRows }]) => { if (!cancelled) setRows(sheetGridRows(data)); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
    };
  }, [workbook, visible, sheetIndex]);
  if (failed) return <NoPreview file={file} reason={uiText("This workbook is too large to show here.")} />;
  if (!rows) return <Loading />;
  return (
    <div className="flex min-h-full flex-col">
      {visible.length > 1 ? (
        <div className="flex shrink-0 gap-1 px-5 pt-4" role="tablist" aria-label={uiText("Sheets")}>
          {visible.map((sheet, index) => (
            <button
              key={sheet.name}
              type="button"
              role="tab"
              aria-selected={index === sheetIndex}
              onClick={() => setSheetIndex(index)}
              className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150 ${index === sheetIndex ? "bg-[var(--oa-ink)] text-[var(--oa-on-ink)]" : "text-[var(--oa-muted)] hover:bg-[var(--oa-chip)]"}`}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      ) : null}
      <Grid rows={rows} />
    </div>
  );
}

function Grid({ rows }: { rows: string[][] }) {
  const [header = [], ...body] = rows.slice(0, 1_000);
  const columns = Math.max(header.length, ...body.map((row) => row.length));
  return (
    <div className="overflow-auto p-5">
      <table className="min-w-full border-separate border-spacing-0 overflow-hidden rounded-xl bg-[var(--oa-surface)] text-left text-[12.5px] leading-5 shadow-[var(--oa-card-shadow)]">
        <thead className="sticky top-0">
          <tr>
            {Array.from({ length: columns }, (_, index) => (
              <th key={index} className="whitespace-nowrap border-b border-[var(--oa-hairline)] bg-[var(--oa-tray)] px-3 py-2 font-semibold text-[var(--oa-text)]">{header[index] ?? ""}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {Array.from({ length: columns }, (_, index) => (
                <td key={index} className="whitespace-nowrap border-b border-[var(--oa-row-line)] px-3 py-1.5 tabular-nums text-[var(--oa-text)]">{row[index] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function parseDelimited(content: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];
    if (quoted) {
      if (char === '"' && next === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") {
      cell += char;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.length ? rows : [[""]];
}
