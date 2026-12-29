/** @jsxImportSource react */
import { useMemo, useRef } from "react";
import type * as React from "react";
import { Loader2 } from "lucide-react";

import { renderMarkdownHtml } from "@/components/markdown/markdown-primitive";
import { useMermaidEnhancer } from "@/components/markdown/mermaid";
import { MermaidZoomPortals } from "@/components/markdown/mermaid-zoom-viewport";
import { useSelectionStableValue } from "@/components/markdown/selection-stability";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/i18n";
import { useOfficeVisualReview } from "@/lib/target-provider";
import { cn } from "@/lib/utils";
import { MarkdownBlock } from "../surface/markdown";
import "./markdown-preview.css";

interface PreviewLoadingProps extends React.ComponentProps<"div"> {}

export function PreviewLoading({ className, ...props }: PreviewLoadingProps) {
  return (
    <div className={cn("flex h-full items-center justify-center text-muted-foreground", className)} {...props}>
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

export function OfficePreviewLoading({ visual = false }: { visual?: boolean } = {}) {
  return (
    <div role="status" aria-label={visual ? t("session.opening_preview") : t("artifact.office_loading")} className="space-y-3 p-4">
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

interface PreviewErrorProps extends React.ComponentProps<"div"> {
  message: string;
}

export function PreviewError({ message, className, ...props }: PreviewErrorProps) {
  return <div className={cn("p-4 text-sm text-muted-foreground", className)} {...props}>{message}</div>;
}

interface PlainTextProps extends React.ComponentProps<"pre"> {
  content: string;
}

export function PlainText({ content, className, ...props }: PlainTextProps) {
  return <pre className={cn("h-full overflow-auto p-4 text-xs leading-5 text-foreground whitespace-pre-wrap", className)} {...props}>{content}</pre>;
}

interface MarkdownPreviewProps extends React.ComponentProps<"div"> {
  content: string;
  mermaidSource?: boolean;
}

function mermaidSourceMarkdown(content: string) {
  let longestBacktickRun = 2;
  let currentBacktickRun = 0;
  for (const character of content) {
    currentBacktickRun = character === "`" ? currentBacktickRun + 1 : 0;
    if (currentBacktickRun > longestBacktickRun) longestBacktickRun = currentBacktickRun;
  }
  const fence = "`".repeat(longestBacktickRun + 1);
  return `${fence}mermaid\n${content}\n${fence}`;
}

const reportAttributes = new Set([
  "checked", "class", "d", "disabled", "focusable", "height", "hidden", "rel", "role", "start", "target", "title",
  "type", "viewBox", "width", "xmlns",
]);

function offlineReportHtml(html: string) {
  if (!html || typeof document === "undefined") return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const element of template.content.querySelectorAll("*")) {
    if (element.matches("img")) {
      element.replaceWith(element.getAttribute("alt") ?? "");
    } else if (element.matches("audio, embed, form, iframe, link, meta, object, script, source, style, template, track, video")) {
      element.remove();
    } else {
      for (const { name, value } of Array.from(element.attributes)) {
        if (reportAttributes.has(name) || name.startsWith("aria-") || name.startsWith("data-openwork-")) continue;
        if (name === "href" && element.tagName === "A") continue;
        if (name === "style" && /^[\w\s#.,:%;+-]*$/.test(value)) continue;
        element.removeAttribute(name);
      }
    }
  }
  return template.innerHTML;
}

function OfflineMarkdownReport({ content }: { content: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const reportHtml = useMemo(() => offlineReportHtml(renderMarkdownHtml(content, "surface")), [content]);
  const html = useSelectionStableValue(rootRef, reportHtml);
  const innerHtml = useMemo(() => ({ __html: html }), [html]);
  const diagrams = useMermaidEnhancer(rootRef, html, true);
  return (
    <>
      <div ref={rootRef} className="markdown-content select-text" dangerouslySetInnerHTML={innerHtml} />
      <MermaidZoomPortals diagrams={diagrams} />
    </>
  );
}

export function MarkdownPreview({ content, mermaidSource = false, className, ...props }: MarkdownPreviewProps) {
  const report = useOfficeVisualReview() && !mermaidSource;
  const mayEmbedResources = content.includes("![") || content.includes("<");
  return (
    <div
      data-openwork-markdown-preview=""
      data-openwork-mermaid-artifact={mermaidSource ? "" : undefined}
      className={cn("h-full overflow-auto", report ? "artifact-markdown-reader" : "p-4", className)}
      {...props}
    >
      {report && mayEmbedResources
        ? <OfflineMarkdownReport content={content} />
        : <MarkdownBlock text={mermaidSource ? mermaidSourceMarkdown(content) : content} />}
    </div>
  );
}

interface TextHTMLPreviewProps {
  type: "text";
  title: string;
  content: string;
}

interface BinaryHTMLPreviewProps {
  type: "binary";
  title: string;
  url: string;
}

type HTMLPreviewProps = { className?: string } & (TextHTMLPreviewProps | BinaryHTMLPreviewProps);

export const HTML_PREVIEW_SANDBOX = "allow-scripts";

export function HTMLPreview({ className, ...props }: HTMLPreviewProps) {
  if (props.type === "text") {
    return <iframe srcDoc={props.content} title={props.title} className={cn("h-full w-full border-0", className)} sandbox={HTML_PREVIEW_SANDBOX} />;
  }

  return <iframe src={props.url} title={props.title} className={cn("h-full w-full border-0", className)} sandbox={HTML_PREVIEW_SANDBOX} />;
}

interface PdfPreviewProps {
  url: string;
  title: string;
  className?: string;
}

export function PdfPreview({ url, title, className }: PdfPreviewProps) {
  return <embed src={url} type="application/pdf" title={title} data-testid="artifact-pdf-preview" className={cn("h-full w-full border-0", className)} />;
}

interface ImagePreviewProps extends React.ComponentProps<"div"> {
  src: string;
  alt: string;
}

export function ImagePreview({ src, alt, className, ...props }: ImagePreviewProps) {
  return (
    <div className={cn("flex h-full items-center justify-center overflow-auto bg-muted/30 p-3", className)} {...props}>
      <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
    </div>
  );
}

interface PreviewUnavailableProps extends React.ComponentProps<"div"> {}

export function PreviewUnavailable({ className, ...props }: PreviewUnavailableProps) {
  return <div className={cn("p-4 text-sm text-muted-foreground", className)} {...props}>{t("session.preview_unavailable_open_externally_to_view")}</div>;
}
