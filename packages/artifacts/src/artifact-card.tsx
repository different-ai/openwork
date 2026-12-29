"use client";

import { AppWindow, File, FileSpreadsheet, FileText, Film, Globe, Image as ImageIcon, Music, Presentation, type LucideIcon } from "lucide-react";
import { useId, useMemo } from "react";
import {
  useArtifactHost,
  useArtifactHtml,
  useArtifactImageUrl,
  useArtifactMarkdownCardText,
  useArtifactPreview,
  useArtifactPreviewPage,
  useOpenArtifact,
  useOpenArtifactId,
} from "./adapter";
import { artifactColor, artifactKind, artifactLabel, artifactTitle, documentExcerpt, documentTitle, staticAppHtml, visualOfficeKind, type ArtifactItem, type ArtifactKind } from "./artifact";
import { uiText } from "./ui-text";

const ICONS: Record<ArtifactKind, LucideIcon> = {
  html: Globe,
  app: AppWindow,
  image: ImageIcon,
  pdf: FileText,
  video: Film,
  audio: Music,
  markdown: FileText,
  text: FileText,
  csv: FileSpreadsheet,
  sheet: FileSpreadsheet,
  slides: Presentation,
  document: FileText,
  other: File,
};

/** Small typed icon on a crisp tile, used on cards and in the preview header. */
export function ArtifactIcon({ kind, size = 28, workbotCompat }: { kind: ArtifactKind; size?: number; workbotCompat?: boolean }) {
  const Icon = ICONS[kind];
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-[8px] bg-[var(--oa-surface)] shadow-[0_0_0_1px_var(--oa-ring)]"
      style={{ width: size, height: size }}
      data-artifact-icon={kind}
      {...(workbotCompat ? { "data-workbot-artifact-icon": kind } : {})}
    >
      <Icon size={Math.round(size * 0.55)} strokeWidth={1.75} style={{ color: artifactColor(kind) }} />
    </span>
  );
}

/** Preview card for one artifact: live thumbnail, icon, title, type label, and open state ring. */
export function ArtifactCard({ file }: { file: ArtifactItem }) {
  const host = useArtifactHost();
  const open = useOpenArtifact();
  const openId = useOpenArtifactId();
  const kind = visualOfficeKind(file, host.officeVisualReview) ?? artifactKind(file);
  const html = useArtifactHtml(file);
  const title = artifactTitle(file, html);
  const label = artifactLabel(file, host.officeVisualReview);
  const isOpen = openId === file.id;
  if (host.officeVisualReview === true && kind === "markdown") {
    return <MarkdownCard file={file} isOpen={isOpen} workbotCompat={host.workbotCompat} onOpen={() => open(file)} />;
  }
  return (
    <div
      className="group relative flex w-full min-w-0 flex-col gap-2.5"
      data-artifact-card={file.id}
      data-open={isOpen || undefined}
      {...(host.workbotCompat ? { "data-workbot-artifact-card": file.id } : {})}
    >
      <div
        aria-hidden
        className={`aspect-[16/10] w-full overflow-hidden rounded-[16px] bg-[var(--oa-tray)] transition-shadow duration-150 ease-out ${isOpen ? "shadow-[0_0_0_2px_var(--oa-open-ring)]" : "shadow-[var(--oa-card-shadow)] group-hover:shadow-[var(--oa-card-shadow-hover)]"}`}
        data-artifact-thumbnail=""
        {...(host.workbotCompat ? { "data-workbot-artifact-thumbnail": "" } : {})}
      >
        <ArtifactThumbnail file={file} kind={kind} html={html} />
      </div>
      <div aria-hidden className="flex min-w-0 items-center gap-2.5 px-0.5">
        <ArtifactIcon kind={kind} workbotCompat={host.workbotCompat} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] font-semibold leading-5 tracking-[-0.01em] text-[var(--oa-text)]">{title}</span>
          <span className="truncate text-[12px] leading-4 text-[var(--oa-muted)]">{label}</span>
        </span>
      </div>
      <button
        type="button"
        onClick={() => open(file)}
        aria-label={`${title}, ${label}`}
        title={file.name}
        className="absolute -inset-1.5 rounded-[20px] focus-visible:outline-none focus-visible:shadow-[var(--oa-focus)]"
      />
    </div>
  );
}

function MarkdownCard({ file, isOpen, workbotCompat, onOpen }: { file: ArtifactItem; isOpen: boolean; workbotCompat?: boolean; onOpen: () => void }) {
  const content = useArtifactMarkdownCardText(file);
  const { title, excerpt } = useMemo(() => ({
    title: documentTitle(file.name, content),
    excerpt: content ? documentExcerpt(content) : "",
  }), [file.name, content]);
  const excerptId = useId();
  return (
    <button
      type="button"
      data-artifact-card={file.id}
      data-open={isOpen || undefined}
      {...(workbotCompat ? { "data-workbot-artifact-card": file.id } : {})}
      onClick={onOpen}
      aria-label={uiText("Open {title}", { title })}
      aria-describedby={excerpt ? excerptId : undefined}
      className={`flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-xl bg-[var(--oa-surface)] p-3 text-left text-sm transition-shadow duration-150 ease-out motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--oa-ink)] ${isOpen ? "shadow-[0_0_0_2px_var(--oa-open-ring)]" : "shadow-[var(--oa-card-shadow)] hover:shadow-[var(--oa-card-shadow-hover)]"}`}
    >
      <ArtifactIcon kind="markdown" workbotCompat={workbotCompat} />
      <span className="flex min-w-0 flex-1 flex-col self-center leading-5">
        <span className="truncate font-semibold text-[var(--oa-text)]">{title}</span>
        {excerpt && <span id={excerptId} className="line-clamp-2 break-words text-[var(--oa-muted)]">{excerpt}</span>}
      </span>
      <span aria-hidden className="shrink-0 self-center font-medium text-[var(--oa-ink)]">{uiText("Open")}</span>
    </button>
  );
}

/** Thumbnail preview inside an artifact card: image, rendered page, static inert HTML, or typed placeholder. */
export function ArtifactThumbnail({ file, kind, html }: { file: ArtifactItem; kind: ArtifactKind; html: string | null }) {
  if (kind === "image") return <ImageThumbnail file={file} kind={kind} />;
  if (kind === "html") return html === null ? <Placeholder kind={kind} /> : <AppThumbnail html={html} />;
  if (kind === "pdf" || kind === "slides" || kind === "document") return <PageThumbnail file={file} kind={kind} />;
  return <Placeholder kind={kind} />;
}

function ImageThumbnail({ file, kind }: { file: ArtifactItem; kind: ArtifactKind }) {
  const url = useArtifactImageUrl(file.id, file.updatedAt);
  return url ? <img src={url} alt="" className="oa-fade-in block h-full w-full object-contain p-2" /> : <Placeholder kind={kind} />;
}

function AppThumbnail({ html }: { html: string }) {
  const page = useMemo(() => staticAppHtml(html), [html]);
  if (page === null) return <Placeholder kind="html" />;
  return (
    <span className="relative block h-full w-full overflow-hidden bg-white">
      <iframe
        srcDoc={page}
        sandbox=""
        tabIndex={-1}
        title=""
        loading="lazy"
        referrerPolicy="no-referrer"
        className="pointer-events-none absolute left-0 top-0 h-[300%] w-[300%] origin-top-left scale-[0.3333] border-0"
      />
    </span>
  );
}

function PageThumbnail({ file, kind }: { file: ArtifactItem; kind: ArtifactKind }) {
  const preview = useArtifactPreview(file.id, file.updatedAt);
  const page = useArtifactPreviewPage(file.id, 1, file.updatedAt, Boolean(preview.data));
  if (!preview.data || !page.data) return <Placeholder kind={kind} />;
  return (
    <span className="grid h-full w-full place-items-center bg-[var(--oa-tray)] px-[10%] pt-[6%]">
      <img src={page.data} alt="" className="oa-fade-in block h-full w-full rounded-t-[6px] object-cover object-top shadow-[var(--oa-page-shadow)]" />
    </span>
  );
}

function Placeholder({ kind }: { kind: ArtifactKind }) {
  const host = useArtifactHost();
  const Icon = ICONS[kind];
  const color = artifactColor(kind);
  return (
    <span
      className="grid h-full w-full place-items-center"
      style={{ background: `color-mix(in srgb, ${color} 5%, var(--oa-tray))` }}
      data-artifact-placeholder={kind}
      {...(host.workbotCompat ? { "data-workbot-artifact-placeholder": kind } : {})}
    >
      <span className="grid size-14 place-items-center rounded-[14px] bg-[var(--oa-surface)] shadow-[var(--oa-card-shadow)]">
        <Icon size={24} strokeWidth={1.5} style={{ color }} />
      </span>
    </span>
  );
}

/** Responsive grid of artifact cards rendered beneath a reply (1-up large or 2-up grid). */
export function ArtifactCards({ files, className }: { files: readonly ArtifactItem[]; className?: string }) {
  const host = useArtifactHost();
  if (files.length === 0) return null;
  return (
    <div
      className={`oa-row-enter grid gap-x-4 gap-y-5 pl-1.5 pr-1.5 pt-4 ${files.length > 1 ? "max-w-[600px] grid-cols-2" : "max-w-[440px] grid-cols-1"} ${className ?? ""}`}
      data-artifacts=""
      {...(host.workbotCompat ? { "data-workbot-artifacts": "" } : {})}
    >
      {files.map((file) => <ArtifactCard key={file.id} file={file} />)}
    </div>
  );
}
