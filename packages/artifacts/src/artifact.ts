import { Lexer, type MarkedToken, type Token } from "marked";
import { uiText } from "./ui-text";

export type ArtifactItem = {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  updatedAt?: number;
};

export type ArtifactPreviewManifest = {
  pages: number;
  width: number;
  height: number;
};

/** What reader shows an artifact, the name it goes by, and its type in plain words. */
export type ArtifactKind =
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "markdown"
  | "text"
  | "csv"
  | "sheet"
  | "slides"
  | "document"
  | "html"
  | "app"
  | "other";

/** An interactive OpenWork App among a reply's outputs: id is `app:<appId>`, name is the app title. */
export const OPENWORK_APP_MEDIA_TYPE = "application/vnd.openwork.app";
export const OPENWORK_APP_ID_PREFIX = "app:";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const isArtifactImage = (mediaType: string) => IMAGE_TYPES.has(mediaType.toLowerCase());

/** The OpenWork App's own id, or null for file artifacts. */
export function openworkAppId(file: Pick<ArtifactItem, "id" | "mediaType">): string | null {
  return file.mediaType === OPENWORK_APP_MEDIA_TYPE && file.id.startsWith(OPENWORK_APP_ID_PREFIX)
    ? file.id.slice(OPENWORK_APP_ID_PREFIX.length)
    : null;
}

/** Query parameter naming an open artifact in a shareable page address. */
export const ARTIFACT_PARAM = "artifact";

/** Builds a URL with `?artifact=<fileId>` for reopening the artifact. */
export function artifactLink(fileId: string, href = window.location.href) {
  const url = new URL(href);
  url.searchParams.set(ARTIFACT_PARAM, fileId);
  return url.toString();
}

export const extensionOf = (name: string) => (name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "");

/** Classifies a file or OpenWork App into the reader kind that renders it. */
export function artifactKind(file: Pick<ArtifactItem, "name" | "mediaType">): ArtifactKind {
  const extension = extensionOf(file.name);
  const type = file.mediaType.toLowerCase();
  if (type === OPENWORK_APP_MEDIA_TYPE) return "app";
  if (isArtifactImage(type) || ["png", "jpg", "jpeg", "gif", "webp"].includes(extension)) return "image";
  if (type === "application/pdf" || extension === "pdf") return "pdf";
  if (type.startsWith("video/") || ["mp4", "mov", "webm", "m4v"].includes(extension)) return "video";
  if (type.startsWith("audio/") || ["mp3", "wav", "m4a", "ogg"].includes(extension)) return "audio";
  if (["md", "markdown"].includes(extension)) return "markdown";
  if (["csv", "tsv"].includes(extension)) return "csv";
  if (extension === "xlsx") return "sheet";
  if (extension === "pptx") return "slides";
  if (extension === "docx") return "document";
  if (["html", "htm"].includes(extension)) return "html";
  if (type.startsWith("text/") || ["txt", "json", "yaml", "yml", "xml", "log", "py", "js", "ts", "sql"].includes(extension)) return "text";
  return "other";
}

/** Only opted-in hosts can route an Office file to the visual reader. */
export function visualOfficeKind(file: Pick<ArtifactItem, "name" | "mediaType">, enabled?: boolean) {
  if (enabled !== true) return null;
  const kind = artifactKind(file);
  if (kind === "slides" || kind === "document" || kind === "sheet") return kind;
  return kind === "other" && extensionOf(file.name) === "potx" ? "slides" : null;
}

const LABELS: Record<ArtifactKind, string> = {
  html: "Web page",
  app: "Artifact",
  image: "Image",
  pdf: "PDF",
  video: "Video",
  audio: "Audio",
  markdown: "Note",
  text: "Text",
  csv: "Spreadsheet",
  sheet: "Spreadsheet",
  slides: "Presentation",
  document: "Document",
  other: "File",
};

/** Human-readable type label shown beneath an artifact card's title. */
export function artifactLabel(file: Pick<ArtifactItem, "name" | "mediaType">, officeVisualReview?: boolean): string {
  return uiText(LABELS[visualOfficeKind(file, officeVisualReview) ?? artifactKind(file)]);
}

/** Semantic CSS color variable for an artifact kind's icon and placeholder tint. */
export function artifactColor(kind: ArtifactKind): string {
  if (kind === "pdf") return "var(--oa-type-pdf)";
  if (kind === "document") return "var(--oa-type-doc)";
  if (kind === "csv" || kind === "sheet") return "var(--oa-type-sheet)";
  if (kind === "slides") return "var(--oa-type-slides)";
  if (kind === "image" || kind === "video") return "var(--oa-type-image)";
  if (kind === "html" || kind === "app") return "var(--oa-type-app)";
  return "var(--oa-muted)";
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Extracts an HTML document's `<title>`, or null when absent. */
export function htmlTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html.slice(0, 65_536));
  const title = match?.[1]
    ?.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
      if (code.startsWith("#x") || code.startsWith("#X")) return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
      if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
      return ENTITIES[code.toLowerCase()] ?? entity;
    })
    .replace(/\s+/g, " ")
    .trim();
  return title ? title.slice(0, 120) : null;
}

/** Display title shown on an artifact card and preview header. */
export function artifactTitle(file: Pick<ArtifactItem, "name"> & { mediaType?: string }, html?: string | null): string {
  if (file.mediaType === OPENWORK_APP_MEDIA_TYPE) return file.name;
  const fromHtml = html ? htmlTitle(html) : null;
  if (fromHtml) return fromHtml;
  const extension = extensionOf(file.name);
  const base = extension ? file.name.slice(0, -(extension.length + 1)) : file.name;
  return base.trim() || file.name;
}

const DOCUMENT_SCAN_LIMIT = 65_536;
const DOCUMENT_TITLE_LIMIT = 120;
const DOCUMENT_EXCERPT_LIMIT = 200;

function documentTokens(content: string) {
  const source = content.slice(0, DOCUMENT_SCAN_LIMIT)
    .replace(/^\uFEFF/, "")
    .replace(/^---[ \t]*\r?\n(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, "");
  return Lexer.lex(source);
}

function isDocumentToken<T extends MarkedToken["type"]>(
  token: Token,
  ...types: T[]
): token is Extract<MarkedToken, { type: T }> {
  return types.some((type) => token.type === type);
}

function documentInline(tokens: Token[], includeCode: boolean): string {
  return tokens.map((token) => {
    if (isDocumentToken(token, "strong", "em", "del", "link")) return documentInline(token.tokens, includeCode);
    if (isDocumentToken(token, "text")) return token.tokens ? documentInline(token.tokens, includeCode) : token.text;
    if (isDocumentToken(token, "escape", "image")) return token.text;
    if (isDocumentToken(token, "codespan")) return includeCode ? token.text : " ";
    return token.type === "br" ? " " : "";
  }).join("");
}

function documentDisplayText(text: string): string {
  return text
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
      if (!code.startsWith("#")) return ENTITIES[code.toLowerCase()] ?? entity;
      const hex = code[1].toLowerCase() === "x";
      const point = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : "";
    })
    .replace(/(^|[\s(\[{=:])(?:"(?:file:\/\/|[a-z]:[\\/]|\.{1,2}[\\/]|~?[\\/])[^"\r\n]*"|'(?:file:\/\/|[a-z]:[\\/]|\.{1,2}[\\/]|~?[\\/])[^'\r\n]*')/gi, "$1")
    .replace(/(^|[\s("'\[{=:])(?:file:\/\/|https?:\/\/|[a-z]:[\\/]|\.{1,2}[\\/]|~?[\\/]|[^\s<>"'()[\]{}\\/:=]+[\\/])[^\s<>"'()[\]{}]*/gi, "$1")
    .replace(/\(\s*\)|\[\s*\]|"\s*"|'\s*'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function boundedDocumentText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "");
  const space = prefix.lastIndexOf(" ");
  return `${(space >= limit / 2 ? prefix.slice(0, space) : prefix).trimEnd()}…`;
}

/** Plain display title from the first usable Markdown heading, or the file's basename stem. */
export function documentTitle(filename: string, content?: string): string {
  if (content) {
    for (const token of documentTokens(content)) {
      if (!isDocumentToken(token, "heading")) continue;
      const title = documentDisplayText(documentInline(token.tokens, true));
      if (/[\p{L}\p{N}]/u.test(title)) return boundedDocumentText(title, DOCUMENT_TITLE_LIMIT);
    }
  }
  const basename = filename.trim().split(/[\\/]/).pop() ?? "";
  const stem = basename.replace(/(.+)\.[^.]*$/, "$1").replace(/^\.+/, "");
  const title = documentDisplayText(stem.replace(/[_-]+/g, " "));
  return boundedDocumentText(title.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()) || uiText("Document"), DOCUMENT_TITLE_LIMIT);
}

function* documentProse(tokens: Token[]): Generator<string> {
  for (const token of tokens) {
    if (isDocumentToken(token, "paragraph")) {
      yield documentInline(token.tokens, false);
    } else if (isDocumentToken(token, "text")) {
      yield token.tokens ? documentInline(token.tokens, false) : token.text;
    } else if (isDocumentToken(token, "blockquote")) {
      yield* documentProse(token.tokens);
    } else if (isDocumentToken(token, "list")) {
      for (const item of token.items) yield* documentProse(item.tokens);
    }
  }
}

/** Bounded plain-text preview of the first readable body passage; skips Markdown code and headings. */
export function documentExcerpt(content: string): string {
  for (const passage of documentProse(documentTokens(content))) {
    const text = documentDisplayText(passage);
    if (/[\p{L}\p{N}]/u.test(text)) return boundedDocumentText(text, DOCUMENT_EXCERPT_LIMIT);
  }
  return "";
}

/** Content Security Policy blocking all network requests in static HTML thumbnails. */
export const THUMBNAIL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'";

/** Strips scripts, handlers, and external URLs from HTML so it renders safely as a static thumbnail. */
export function staticAppHtml(
  html: string,
  parser: { parseFromString(source: string, type: "text/html"): Document } | null = typeof DOMParser === "undefined" ? null : new DOMParser(),
): string | null {
  if (!parser) return null;
  const renamed = html.replace(/([\s/"'])(src|srcset|href|xlink:href|poster|background|data|action|formaction|ping)(\s*=)/gi, "$1data-wb-inert-$2$3");
  const doc = parser.parseFromString(renamed, "text/html");
  for (const node of doc.querySelectorAll("script, noscript, template, iframe, frame, frameset, object, embed, applet, link, base, meta, portal, form")) {
    node.remove();
  }
  const inertCss = (css: string) => css.replace(/@import[^;]*;?/gi, "").replace(/url\(\s*(?!['"]?\s*data:)[^)]*\)/gi, "none");
  for (const style of doc.querySelectorAll("style")) style.textContent = inertCss(style.textContent ?? "");
  for (const element of doc.querySelectorAll("[style]")) element.setAttribute("style", inertCss(element.getAttribute("style") ?? ""));
  for (const element of doc.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      if (!attribute.name.toLowerCase().startsWith("data-wb-inert-")) continue;
      element.removeAttribute(attribute.name);
      const original = attribute.name.slice("data-wb-inert-".length);
      if (/^(src|xlink:href|href)$/i.test(original) && attribute.value.trim().toLowerCase().startsWith("data:image/")) {
        element.setAttribute(original, attribute.value);
      }
    }
  }
  for (const element of doc.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      if (
        name.startsWith("on")
        || name === "ping"
        || name === "srcset"
        || ((name === "src" || name.endsWith("href") || name === "action" || name === "formaction" || name === "poster" || name === "background" || name === "data")
          && !attribute.value.trim().toLowerCase().startsWith("data:"))
      ) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  const letters = (node: Node | null) => (node?.textContent ?? "").replace(/\s+/g, "").length;
  const text = letters(doc.body) - [...doc.body.querySelectorAll("style")].reduce((total, style) => total + letters(style), 0);
  const visible = text >= 12 || Boolean(doc.body.querySelector("img, svg, picture, video"));
  if (!visible) return null;
  const policy = doc.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", THUMBNAIL_CSP);
  doc.head.prepend(policy);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

const TAB_TYPES: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
};

/** Safe blob MIME type when opening a non-HTML artifact in a new browser tab. */
export const tabType = (name: string): string | null => TAB_TYPES[extensionOf(name)] ?? null;
