/** @jsxImportSource react */
import { useCallback, useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  extractDocxDocument,
  OfficeSizeLimitError,
  type DocxBlock,
  type DocxBorder,
  type DocxImage,
  type DocxPage,
  type DocxParagraph,
  type DocxRun,
  type DocxTable,
  type DocxTextRun,
} from "@openwork/workbook";

import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

import { OfficePreviewLoading, PreviewError } from "./preview";

const bufferIds = new WeakMap<ArrayBuffer, number>();
let nextBufferId = 0;
function bufferId(bytes: ArrayBuffer): number {
  const existing = bufferIds.get(bytes);
  if (existing !== undefined) return existing;
  const id = nextBufferId++;
  bufferIds.set(bytes, id);
  return id;
}

const SANS_FALLBACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif';
const SERIF_FALLBACK = 'Georgia, "Times New Roman", Times, serif';
const MONO_FALLBACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

function resolveCssFontFamily(name: string | undefined): string {
  if (!name) return SANS_FALLBACK;
  const clean = name.replace(/["';{}<>]/g, "").trim();
  if (!clean) return SANS_FALLBACK;
  const lower = clean.toLowerCase();
  if (lower === "calibri" || lower === "aptos" || lower === "carlito") {
    return `"${clean}", "Carlito", ${SANS_FALLBACK}`;
  }
  if (lower.includes("mono") || lower === "consolas" || lower === "courier new" || lower === "courier") {
    return `"${clean}", ${MONO_FALLBACK}`;
  }
  if (lower === "cambria" || lower === "georgia" || lower.includes("times") || (lower.includes("serif") && !lower.includes("sans"))) {
    return `"${clean}", ${SERIF_FALLBACK}`;
  }
  return `"${clean}", ${SANS_FALLBACK}`;
}

function cssBorder(border: DocxBorder | undefined): string | undefined {
  if (!border) return undefined;
  return `${border.width.toFixed(2)}px ${border.style} ${border.color}`;
}

function encodeMediaDataUrl(mimeType: string, bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + step)));
  }
  return `data:${mimeType};base64,${btoa(chunks.join(""))}`;
}

function textRunStyle(run: DocxTextRun): CSSProperties {
  const decorations: string[] = [];
  if (run.underline) decorations.push("underline");
  if (run.strike) decorations.push("line-through");

  const style: CSSProperties = {
    fontFamily: run.fontFamily ? resolveCssFontFamily(run.fontFamily) : undefined,
    fontSize: run.fontSize !== undefined ? `${run.fontSize.toFixed(2)}px` : undefined,
    fontWeight: run.bold === true ? 700 : run.bold === false ? 400 : undefined,
    fontStyle: run.italic === true ? "italic" : run.italic === false ? "normal" : undefined,
    textDecoration: decorations.length > 0 ? decorations.join(" ") : run.underline === false ? "none" : undefined,
    color: run.color,
    backgroundColor: run.highlight ?? run.background,
    textTransform: run.allCaps ? "uppercase" : undefined,
    fontVariant: run.smallCaps ? "small-caps" : undefined,
    letterSpacing: run.letterSpacing !== undefined ? `${run.letterSpacing.toFixed(2)}px` : undefined,
  };

  if (run.vertAlign === "superscript") {
    style.verticalAlign = "super";
    style.fontSize = run.fontSize !== undefined ? `${(run.fontSize * 0.72).toFixed(2)}px` : "0.72em";
    style.lineHeight = 0;
  } else if (run.vertAlign === "subscript") {
    style.verticalAlign = "sub";
    style.fontSize = run.fontSize !== undefined ? `${(run.fontSize * 0.72).toFixed(2)}px` : "0.72em";
    style.lineHeight = 0;
  }

  return style;
}

function DocxImageView({
  image,
  href,
  mediaUrls,
}: {
  image: DocxImage;
  href?: string;
  mediaUrls: Record<string, string>;
}) {
  const src = mediaUrls[image.mediaPath];
  if (!src) return null;

  const imgStyle: CSSProperties = {
    width: image.width !== undefined ? `${image.width.toFixed(1)}px` : undefined,
    maxWidth: "100%",
    height: image.height !== undefined && image.width !== undefined ? "auto" : image.height !== undefined ? `${image.height.toFixed(1)}px` : "auto",
    display: image.display === "inline" ? "inline-block" : "block",
    verticalAlign: image.display === "inline" ? "baseline" : undefined,
  };

  const imgEl = (
    <img
      src={src}
      alt={image.alt ?? ""}
      title={image.title}
      style={imgStyle}
      className="rounded-[2px] object-contain"
    />
  );

  const wrapped = href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-block">
      {imgEl}
    </a>
  ) : imgEl;

  if (image.display === "float-left") {
    return <span style={{ float: "left", marginRight: 14, marginBottom: 8, maxWidth: "55%" }}>{wrapped}</span>;
  }
  if (image.display === "float-right") {
    return <span style={{ float: "right", marginLeft: 14, marginBottom: 8, maxWidth: "55%" }}>{wrapped}</span>;
  }
  if (image.display === "block") {
    const justify = image.align === "center" ? "center" : image.align === "right" ? "flex-end" : "flex-start";
    return (
      <span style={{ display: "flex", justifyContent: justify, width: "100%", marginTop: 6, marginBottom: 6 }}>
        {wrapped}
      </span>
    );
  }
  return wrapped;
}

function DocxRunView({
  run,
  mediaUrls,
  idPrefix,
}: {
  run: DocxRun;
  mediaUrls: Record<string, string>;
  idPrefix: string;
}) {
  if (run.kind === "break") return <br />;
  if (run.kind === "tab") {
    return <span style={{ display: "inline-block", minWidth: "2.25em" }}>{"\t"}</span>;
  }
  if (run.kind === "image") {
    return <DocxImageView image={run.image} href={run.href} mediaUrls={mediaUrls} />;
  }
  if (run.kind === "footnoteRef") {
    return (
      <a
        href={`#${idPrefix}-fn-${run.id}`}
        style={{
          verticalAlign: "super",
          fontSize: "0.72em",
          lineHeight: 0,
          color: "#2563eb",
          textDecoration: "none",
          fontWeight: 600,
          paddingLeft: "1px",
          paddingRight: "1px",
        }}
      >
        {run.label}
      </a>
    );
  }

  const style = textRunStyle(run);
  if (run.href) {
    return (
      <a
        href={run.href}
        target="_blank"
        rel="noopener noreferrer"
        style={style}
        className="hover:opacity-80"
      >
        {run.text}
      </a>
    );
  }
  if (run.anchor) {
    return (
      <a
        href={`#${idPrefix}-bm-${run.anchor}`}
        style={style}
        className="hover:opacity-80"
      >
        {run.text}
      </a>
    );
  }
  return <span style={style}>{run.text}</span>;
}

function DocxParagraphView({
  paragraph,
  mediaUrls,
  idPrefix,
  compactTrailing,
}: {
  paragraph: DocxParagraph;
  mediaUrls: Record<string, string>;
  idPrefix: string;
  compactTrailing?: boolean;
}) {
  const hasVisibleContent = paragraph.runs.length > 0;
  const hasBackground = Boolean(paragraph.background);
  const hasSideBorder = Boolean(paragraph.borders?.left || paragraph.borders?.right);
  const hasTopBorder = Boolean(paragraph.borders?.top);
  const hasBottomBorder = Boolean(paragraph.borders?.bottom);

  const basePadRight = paragraph.indentRight !== undefined && paragraph.indentRight > 0 ? paragraph.indentRight : 0;
  const boxPadX = hasBackground || hasSideBorder ? 10 : 0;
  const boxPadTop = hasBackground ? 6 : hasTopBorder ? 4 : 0;
  const boxPadBottom = hasBackground ? 6 : hasBottomBorder ? 4 : 0;

  const style: CSSProperties = {
    marginTop: paragraph.spaceBefore !== undefined ? `${paragraph.spaceBefore.toFixed(1)}px` : "0px",
    marginBottom: compactTrailing ? "0px" : paragraph.spaceAfter !== undefined ? `${paragraph.spaceAfter.toFixed(1)}px` : "0px",
    textAlign: paragraph.align,
    lineHeight: paragraph.lineHeightPx !== undefined
      ? `${paragraph.lineHeightPx.toFixed(1)}px`
      : paragraph.lineHeightRatio !== undefined
        ? paragraph.lineHeightRatio
        : 1.25,
    paddingTop: boxPadTop > 0 ? `${boxPadTop}px` : undefined,
    paddingBottom: boxPadBottom > 0 ? `${boxPadBottom}px` : undefined,
    paddingRight: basePadRight + boxPadX > 0 ? `${(basePadRight + boxPadX).toFixed(1)}px` : undefined,
    backgroundColor: paragraph.background,
    borderTop: cssBorder(paragraph.borders?.top),
    borderRight: cssBorder(paragraph.borders?.right),
    borderBottom: cssBorder(paragraph.borders?.bottom),
    borderLeft: cssBorder(paragraph.borders?.left),
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    tabSize: 6,
  };

  const anchorNodes = paragraph.bookmarks?.map((bm) => (
    <span key={bm} id={`${idPrefix}-bm-${bm}`} />
  ));

  const contentNodes: ReactNode = hasVisibleContent ? (
    <>
      {anchorNodes}
      {paragraph.runs.map((run, index) => (
        <DocxRunView key={index} run={run} mediaUrls={mediaUrls} idPrefix={idPrefix} />
      ))}
    </>
  ) : (
    <>
      {anchorNodes}
      {"\u00a0"}
    </>
  );

  if (paragraph.listMarker) {
    const totalLeft = Math.max(0, paragraph.indentLeft ?? 36);
    const hanging = Math.max(16, paragraph.hangingIndent ?? 18);
    const markerLeft = Math.max(0, totalLeft - hanging);
    const markerStyle: CSSProperties = {
      flexShrink: 0,
      minWidth: `${hanging.toFixed(1)}px`,
      paddingRight: "6px",
      color: paragraph.listMarker.color,
      fontSize: paragraph.listMarker.fontSize !== undefined ? `${paragraph.listMarker.fontSize.toFixed(1)}px` : undefined,
      fontWeight: paragraph.listMarker.bold ? 700 : undefined,
      fontVariantNumeric: paragraph.listMarker.ordered ? "tabular-nums" : undefined,
    };

    return (
      <div
        role="listitem"
        data-docx-list-level={paragraph.listMarker.level}
        style={{
          ...style,
          display: "flex",
          alignItems: "baseline",
          paddingLeft: `${markerLeft.toFixed(1)}px`,
        }}
      >
        <span aria-hidden="true" style={markerStyle}>{paragraph.listMarker.text}</span>
        <div style={{ flex: 1, minWidth: 0 }}>{contentNodes}</div>
      </div>
    );
  }

  const totalLeft = (paragraph.indentLeft !== undefined && paragraph.indentLeft > 0 ? paragraph.indentLeft : 0) + boxPadX;
  if (totalLeft > 0) {
    style.paddingLeft = `${totalLeft.toFixed(1)}px`;
  }
  if (paragraph.firstLineIndent !== undefined && paragraph.firstLineIndent !== 0) {
    style.textIndent = `${paragraph.firstLineIndent.toFixed(1)}px`;
  } else if (paragraph.hangingIndent !== undefined && paragraph.hangingIndent > 0) {
    style.textIndent = `${(-paragraph.hangingIndent).toFixed(1)}px`;
  }

  if (paragraph.isTitle || paragraph.headingLevel === 1) return <h1 style={style}>{contentNodes}</h1>;
  if (paragraph.headingLevel === 2) return <h2 style={style}>{contentNodes}</h2>;
  if (paragraph.headingLevel === 3) return <h3 style={style}>{contentNodes}</h3>;
  if (paragraph.headingLevel === 4) return <h4 style={style}>{contentNodes}</h4>;
  if (paragraph.headingLevel === 5) return <h5 style={style}>{contentNodes}</h5>;
  if (paragraph.headingLevel === 6) return <h6 style={style}>{contentNodes}</h6>;
  return <p style={style}>{contentNodes}</p>;
}

function DocxTableView({
  table,
  mediaUrls,
  idPrefix,
  contentWidth,
}: {
  table: DocxTable;
  mediaUrls: Record<string, string>;
  idPrefix: string;
  contentWidth: number;
}) {
  const totalGridWidth = table.columnWidthsPx.reduce((sum, w) => sum + w, 0);
  const scaleColumns = totalGridWidth > contentWidth && totalGridWidth > 0 ? contentWidth / totalGridWidth : 1;

  let widthStyle: string | undefined;
  if (table.widthPct !== undefined) widthStyle = `${table.widthPct.toFixed(1)}%`;
  else if (table.widthPx !== undefined) widthStyle = `${Math.min(contentWidth, table.widthPx).toFixed(1)}px`;
  else if (totalGridWidth > 0) widthStyle = `${Math.min(contentWidth, totalGridWidth).toFixed(1)}px`;
  else widthStyle = "100%";

  const marginLeft = table.align === "center" || table.align === "right"
    ? "auto"
    : table.indentLeft !== undefined && table.indentLeft > 0
      ? `${table.indentLeft.toFixed(1)}px`
      : undefined;
  const marginRight = table.align === "center" ? "auto" : undefined;

  let headerRowCount = 0;
  for (const row of table.rows) {
    if (row.isHeader) headerRowCount += 1;
    else break;
  }
  const headerRows = headerRowCount > 0 && headerRowCount < table.rows.length ? table.rows.slice(0, headerRowCount) : [];
  const bodyRows = headerRows.length > 0 ? table.rows.slice(headerRowCount) : table.rows;

  const renderRow = (row: DocxTable["rows"][number], rowIdx: number, isHead: boolean) => (
    <tr key={rowIdx} style={{ height: row.minHeightPx !== undefined ? `${row.minHeightPx.toFixed(1)}px` : undefined }}>
      {row.cells.map((cell, cellIdx) => {
        const cellStyle: CSSProperties = {
          backgroundColor: cell.background,
          borderTop: cssBorder(cell.borders?.top),
          borderRight: cssBorder(cell.borders?.right),
          borderBottom: cssBorder(cell.borders?.bottom),
          borderLeft: cssBorder(cell.borders?.left),
          verticalAlign: cell.verticalAlign ?? "top",
          paddingTop: `${(cell.paddingTop ?? 4).toFixed(1)}px`,
          paddingRight: `${(cell.paddingRight ?? 8).toFixed(1)}px`,
          paddingBottom: `${(cell.paddingBottom ?? 4).toFixed(1)}px`,
          paddingLeft: `${(cell.paddingLeft ?? 8).toFixed(1)}px`,
          width: table.columnWidthsPx.length === 0
            ? (cell.widthPct !== undefined ? `${cell.widthPct.toFixed(1)}%` : cell.widthPx !== undefined ? `${cell.widthPx.toFixed(1)}px` : undefined)
            : undefined,
          textAlign: "left",
          fontWeight: "normal",
        };

        const children = cell.blocks.map((block, bIdx) => (
          <DocxBlockView
            key={bIdx}
            block={block}
            mediaUrls={mediaUrls}
            idPrefix={`${idPrefix}-r${rowIdx}-c${cellIdx}`}
            contentWidth={contentWidth}
            compactTrailing={bIdx === cell.blocks.length - 1}
          />
        ));

        if (isHead) {
          return (
            <th key={cellIdx} colSpan={cell.colSpan > 1 ? cell.colSpan : undefined} rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined} style={cellStyle}>
              {children}
            </th>
          );
        }
        return (
          <td key={cellIdx} colSpan={cell.colSpan > 1 ? cell.colSpan : undefined} rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined} style={cellStyle}>
            {children}
          </td>
        );
      })}
    </tr>
  );

  return (
    <div style={{ marginTop: 6, marginBottom: 10, maxWidth: "100%", overflowX: "auto" }}>
      <table
        style={{
          borderCollapse: "collapse",
          tableLayout: table.columnWidthsPx.length > 0 ? "fixed" : "auto",
          width: widthStyle,
          maxWidth: "100%",
          marginLeft,
          marginRight,
          backgroundColor: table.background,
        }}
      >
        {table.columnWidthsPx.length > 0 ? (
          <colgroup>
            {table.columnWidthsPx.map((w, idx) => (
              <col key={idx} style={{ width: `${(w * scaleColumns).toFixed(1)}px` }} />
            ))}
          </colgroup>
        ) : null}
        {headerRows.length > 0 ? <thead>{headerRows.map((row, idx) => renderRow(row, idx, true))}</thead> : null}
        <tbody>{bodyRows.map((row, idx) => renderRow(row, idx + headerRows.length, false))}</tbody>
      </table>
    </div>
  );
}

function DocxBlockView({
  block,
  mediaUrls,
  idPrefix,
  contentWidth,
  compactTrailing,
}: {
  block: DocxBlock;
  mediaUrls: Record<string, string>;
  idPrefix: string;
  contentWidth: number;
  compactTrailing?: boolean;
}) {
  if (block.kind === "table") {
    return <DocxTableView table={block} mediaUrls={mediaUrls} idPrefix={idPrefix} contentWidth={contentWidth} />;
  }
  return (
    <DocxParagraphView
      paragraph={block}
      mediaUrls={mediaUrls}
      idPrefix={idPrefix}
      compactTrailing={compactTrailing}
    />
  );
}

function DocxPageSheet({
  page,
  containerWidth,
  mediaUrls,
  idPrefix,
}: {
  page: DocxPage;
  containerWidth: number;
  mediaUrls: Record<string, string>;
  idPrefix: string;
}) {
  const [measuredHeight, setMeasuredHeight] = useState(0);

  const observeHeightRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const measure = () => {
      const next = node.offsetHeight;
      if (next > 0) setMeasuredHeight(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const scale = containerWidth > 0 ? Math.min(1, containerWidth / page.width) : 1;
  const scaledWidth = containerWidth > 0 ? Math.round(page.width * scale) : undefined;
  const scaledHeight = measuredHeight > 0 ? Math.ceil(measuredHeight * scale) : undefined;
  const contentWidth = Math.max(200, page.width - page.marginLeft - page.marginRight);
  const topPadding = page.header
    ? Math.max(16, page.marginTop - page.headerMargin - 16)
    : page.marginTop;
  const bottomPadding = page.footer || page.footnotes.length > 0 ? 18 : page.marginBottom;

  return (
    <div
      data-docx-page={page.index + 1}
      aria-label={`Page ${page.index + 1}`}
      className="mx-auto overflow-hidden rounded-lg bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/5"
      style={{
        width: scaledWidth !== undefined ? `${scaledWidth}px` : "100%",
        height: scaledHeight !== undefined ? `${scaledHeight}px` : undefined,
      }}
    >
      <div
        ref={observeHeightRef}
        className="select-text"
        style={{
          width: `${page.width}px`,
          minHeight: `${page.height}px`,
          transform: scale < 1 ? `scale(${scale})` : undefined,
          transformOrigin: "top left",
          display: "flex",
          flexDirection: "column",
          boxSizing: "border-box",
          backgroundColor: "#ffffff",
          color: "#111827",
          fontFamily: SANS_FALLBACK,
          fontSize: "14.67px",
        }}
      >
        {page.header ? (
          <header
            data-docx-header=""
            style={{
              paddingTop: `${Math.min(page.headerMargin, page.marginTop * 0.65).toFixed(1)}px`,
              paddingRight: `${page.marginRight.toFixed(1)}px`,
              paddingBottom: "8px",
              paddingLeft: `${page.marginLeft.toFixed(1)}px`,
              color: "#6b7280",
              fontSize: "12px",
            }}
          >
            {page.header.map((block, idx) => (
              <DocxBlockView
                key={idx}
                block={block}
                mediaUrls={mediaUrls}
                idPrefix={`${idPrefix}-p${page.index}-hdr-${idx}`}
                contentWidth={contentWidth}
                compactTrailing={idx === (page.header?.length ?? 0) - 1}
              />
            ))}
          </header>
        ) : null}

        <div
          style={{
            flex: 1,
            display: "flow-root",
            paddingTop: `${topPadding.toFixed(1)}px`,
            paddingRight: `${page.marginRight.toFixed(1)}px`,
            paddingBottom: `${bottomPadding.toFixed(1)}px`,
            paddingLeft: `${page.marginLeft.toFixed(1)}px`,
          }}
        >
          {page.blocks.map((block, idx) => (
            <DocxBlockView
              key={idx}
              block={block}
              mediaUrls={mediaUrls}
              idPrefix={`${idPrefix}-p${page.index}-b${idx}`}
              contentWidth={contentWidth}
            />
          ))}
        </div>

        {page.footnotes.length > 0 ? (
          <section
            data-docx-footnotes=""
            aria-label="Footnotes"
            style={{
              paddingTop: "8px",
              paddingRight: `${page.marginRight.toFixed(1)}px`,
              paddingBottom: page.footer ? "10px" : `${page.marginBottom.toFixed(1)}px`,
              paddingLeft: `${page.marginLeft.toFixed(1)}px`,
              fontSize: "12px",
              color: "#374151",
            }}
          >
            <div style={{ width: "33%", borderTop: "1px solid #cbd5e1", marginBottom: "8px" }} />
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {page.footnotes.map((footnote) => (
                <div
                  key={footnote.id}
                  id={`${idPrefix}-fn-${footnote.id}`}
                  style={{ display: "flex", alignItems: "baseline", gap: "6px" }}
                >
                  <span style={{ fontSize: "0.8em", fontWeight: 600, color: "#4b5563", flexShrink: 0 }}>
                    {footnote.label}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {footnote.blocks.map((block, idx) => (
                      <DocxBlockView
                        key={idx}
                        block={block}
                        mediaUrls={mediaUrls}
                        idPrefix={`${idPrefix}-fn-${footnote.id}-b${idx}`}
                        contentWidth={contentWidth - 20}
                        compactTrailing={idx === footnote.blocks.length - 1}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {page.footer ? (
          <footer
            data-docx-footer=""
            style={{
              paddingTop: "8px",
              paddingRight: `${page.marginRight.toFixed(1)}px`,
              paddingBottom: `${Math.min(page.footerMargin, page.marginBottom * 0.65).toFixed(1)}px`,
              paddingLeft: `${page.marginLeft.toFixed(1)}px`,
              color: "#6b7280",
              fontSize: "12px",
            }}
          >
            {page.footer.map((block, idx) => (
              <DocxBlockView
                key={idx}
                block={block}
                mediaUrls={mediaUrls}
                idPrefix={`${idPrefix}-p${page.index}-ftr-${idx}`}
                contentWidth={contentWidth}
                compactTrailing={idx === (page.footer?.length ?? 0) - 1}
              />
            ))}
          </footer>
        ) : null}
      </div>
    </div>
  );
}

export function ArtifactDocxPreview({ bytes }: { bytes: ArrayBuffer }) {
  const idPrefix = useId().replace(/:/g, "");
  const [containerWidth, setContainerWidth] = useState(0);

  const { data: doc, error, isPending } = useQuery({
    queryKey: ["artifact-docx-document", bufferId(bytes)],
    queryFn: () => extractDocxDocument(new Uint8Array(bytes)),
    networkMode: "always",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const mediaUrls = useMemo(() => {
    if (!doc) return {};
    const urls: Record<string, string> = {};
    for (const [path, asset] of Object.entries(doc.media)) {
      urls[path] = encodeMediaDataUrl(asset.mimeType, asset.bytes);
    }
    return urls;
  }, [doc]);

  const observeWidthRef = useCallback((node: HTMLOListElement | null) => {
    if (!node) return;
    const measure = () => {
      const next = node.clientWidth;
      if (next > 0) setContainerWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  if (isPending) return <OfficePreviewLoading />;
  if (error || !doc) {
    return (
      <PreviewError
        message={t(error instanceof OfficeSizeLimitError ? "artifact.office_too_large" : "artifact.office_unreadable")}
        role="status"
      />
    );
  }
  if (doc.pages.length === 0) {
    return (
      <PublicPart path="artifacts.editor.office.empty" value={{ format: "docx", label: t("artifact.office_empty") }}>
        {({ label }) => <PreviewError message={label} role="status" />}
      </PublicPart>
    );
  }

  const showPageLabels = doc.pages.length > 1;

  return (
    <div className="h-full overflow-auto bg-muted/30 p-4">
      <ol ref={observeWidthRef} role="list" className="mx-auto flex max-w-[860px] flex-col gap-5">
        {doc.pages.map((page) => (
          <li key={page.index} className="flex flex-col gap-1.5">
            {showPageLabels ? (
              <div className="flex items-center justify-between px-0.5 text-xs tabular-nums text-muted-foreground">
                <PublicPart path="artifacts.editor.office.pageNumber" value={{ number: page.index + 1, count: doc.pages.length }}>
                  <span>Page {page.index + 1}</span>
                </PublicPart>
              </div>
            ) : null}
            <DocxPageSheet
              page={page}
              containerWidth={containerWidth}
              mediaUrls={mediaUrls}
              idPrefix={idPrefix}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}
