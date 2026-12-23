import DOMPurify from "dompurify";
import { gemoji } from "gemoji";
import { Marked, Renderer, TextRenderer, type MarkedExtension, type Token, type Tokens } from "marked";
import { markedEmoji } from "marked-emoji";
import {
  transformerMetaHighlight,
  transformerMetaWordHighlight,
  transformerNotationDiff,
  transformerNotationErrorLevel,
  transformerNotationFocus,
  transformerNotationHighlight,
  transformerNotationWordHighlight,
} from "@shikijs/transformers";
import { bundledLanguages, codeToHtml } from "shiki";

import { faviconUrlForHref } from "@/lib/favicon";
import { t } from "@/i18n";
import { localPathName, parseLocalPathReference } from "@/react-app/domains/session/artifacts/local-path";
import { directoryReference } from "@/react-app/domains/session/artifacts/path-reference-context";

import { markdownMath } from "./markdown-math";
import { parseSessionReference } from "@/components/chat/session-reference";
import { containsInlineHtml, markUnsafeReferenceTokens, stripSessionReferenceAttributes, renderSessionReferenceText, sessionReferenceHtml, type ResolveSessionReference } from "./session-reference-html";

export type MarkdownPresentation = "chat" | "chat-file-actions" | "chat-clientless-file-actions" | "surface" | "remote" | "remote-file-actions";
type RawHtmlMode = "passthrough" | "shiki-only";
type ShikiThemeConfig =
  | { kind: "single"; theme: string }
  | { kind: "dual"; light: string; dark: string };

type MarkdownProfile = {
  rawHtmlMode: RawHtmlMode;
  headingClassName: (depth: number) => string;
  listClassName: (ordered: boolean) => string;
  blockquoteHtml: (html: string, copyText: string | null) => string;
  codeBlockHtml: (text: string, lang: string | undefined) => string;
  codeSpanClassName: string;
  linkPresentation: "chat" | "simple";
  fileChips: "none" | "legacy" | "unified";
  inlineCodeMenu?: boolean;
  imagePresentation: "chat" | "simple" | "link";
  tableHeaderClassName: string;
  tableCellClassName: string;
  tableExpandButton: boolean;
  shikiContainer: (html: string, token: Tokens.Code) => string;
  shikiTheme: ShikiThemeConfig;
};

const MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT = 160;
const MARKDOWN_IMAGE_PREVIEW_MAX_WIDTH = 280;
const CODE_COPY_ICON = `<svg data-openwork-code-copy-icon="" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-3.5 w-3.5" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
const CODE_COPIED_ICON = `<svg data-openwork-code-copy-check-icon="" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-3.5 w-3.5" aria-hidden="true" hidden><path d="M20 6 9 17l-5-5"/></svg>`;
const CODE_WRAP_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-3.5 w-3.5" aria-hidden="true"><path d="M3 6h18M3 12h15a3 3 0 1 1 0 6h-3"/><path d="m12 18-3 3 3 3"/></svg>`;
const TABLE_EXPAND_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-3.5 w-3.5" aria-hidden="true"><path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="M9 21H3v-6"/><path d="m3 21 7-7"/></svg>`;
const INLINE_CODE_FILE_EXTENSIONS = new Set([
  "mp4", "webm", "mov", "m4v", "ogv", "mp3", "wav", "m4a", "csv",
  "astro", "bash", "c", "cc", "cpp", "cs", "css", "dart", "docx", "ex", "exs", "gif", "go", "graphql",
  "h", "hpp", "htm", "html", "java", "jpeg", "jpg", "js", "json", "jsonc", "jsx", "key", "kt", "kts",
  "lua", "markdown", "md", "mdx", "mmd", "mjs", "cjs", "odp", "ods", "pdf", "php", "png", "pot", "potx",
  "ppt", "pptm", "pptx", "prisma", "py", "rb", "rs", "scss", "sh", "sql", "svelte", "svg", "swift",
  "toml", "ts", "tsv", "tsx", "txt", "log", "vue", "webp", "xls", "xlsx", "xml", "yaml", "yml", "zig",
]);

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value: string) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

export function inlineCodeArtifactPath(value: string): string | null {
  if (/^\s*(?:https?|wss?|ftp|mailto|tel|file):/i.test(value)) return null;
  const reference = parseLocalPathReference(value);
  if (!reference) return null;
  const { path } = reference;
  if (path.length > 500 || /[<>"`|?*]/.test(path)) return null;

  const normalized = path.replace(/[\\]+/g, "/");
  const withoutDrive = normalized.replace(/^[A-Za-z]:\//, "/");
  if (withoutDrive.slice(1).includes(":")) return null;

  const filename = localPathName(normalized);
  const extensionIndex = filename.lastIndexOf(".");
  const extension = extensionIndex > 0 ? filename.slice(extensionIndex + 1).toLowerCase() : "";
  return INLINE_CODE_FILE_EXTENSIONS.has(extension) ? path : null;
}

function safeHref(href: string) {
  const trimmed = href.trim();

  if (!trimmed) {
    return "#";
  }

  if (trimmed.startsWith("#") || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);

    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) {
      return trimmed;
    }
  } catch {
    return "#";
  }

  return "#";
}

function alignAttribute(align: Tokens.TableCell["align"]) {
  return align ? ` style="text-align: ${align}"` : "";
}

const SHELL_LANGUAGES = new Set(["bash", "sh", "shell", "zsh", "console", "terminal"]);

export function runnableShellCommand(text: string, lang: string | undefined): string | null {
  const language = lang?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!language || !SHELL_LANGUAGES.has(language)) return null;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const [line] = lines;
  if (lines.length !== 1 || !line) return null;
  const command = line.replace(/^\$\s+/, "").trim();
  return command || null;
}

export const codeRunButtonHtml = () => `<button type="button" data-openwork-code-run-button="" class="select-none absolute right-20 top-2 z-10 inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border/70 bg-background/95 px-2 text-xs font-medium text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60" aria-label="${escapeAttribute(t("chat.run_command_and_continue"))}" title="${escapeAttribute(t("chat.run_command_and_continue"))}"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-3.5 w-3.5" aria-hidden="true"><path d="M6 4v16l14-8z"/></svg><span data-openwork-code-run-label="">${escapeHtml(t("common.run"))}</span></button>`;

function codeLanguageClass(lang: string | undefined) {
  const normalized = lang?.trim().split(/\s+/)[0];

  return normalized ? ` class="language-${escapeAttribute(normalized)}"` : "";
}

const emojiAliases = Object.fromEntries(gemoji.flatMap(({ emoji, names }) => names.map((name) => [name, emoji])));

const SHORTCODE_NEIGHBOR = /[A-Za-z0-9]/;

function emojiShortcodes(): MarkedExtension<string, string> {
  const { extensions } = markedEmoji({
    emojis: emojiAliases,
    renderer: (token) => escapeHtml(token.emoji),
  });

  return {
    extensions: (extensions ?? []).map((extension) => {
      if (!("tokenizer" in extension) || !extension.tokenizer) return extension;
      const tokenize = extension.tokenizer;
      return {
        ...extension,
        tokenizer(src, tokens) {
          const token = tokenize.call(this, src, tokens);
          if (!token) return token;
          const before = tokens.at(-1)?.raw.at(-1) ?? "";
          const after = src.charAt(token.raw.length);
          return SHORTCODE_NEIGHBOR.test(before) || SHORTCODE_NEIGHBOR.test(after) ? undefined : token;
        },
      };
    }),
  };
}

const COPY_LABELS = {
  code: { get copy() { return t("chat.copy_code_block"); }, copied: "Code block copied" },
  quote: { get copy() { return t("chat.copy_quote"); }, get copied() { return t("chat.quote_copied"); } },
};

function copyButton(attribute: string, label: string) {
  return `<button type="button" ${attribute} class="select-none absolute right-2 top-2 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-background/95 text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="${label}" title="${label}">${CODE_COPY_ICON}${CODE_COPIED_ICON}<span data-openwork-code-copy-label="" class="sr-only" aria-live="polite">${label}</span></button>`;
}

function codeCopyButton() {
  return copyButton(`data-openwork-code-copy=""`, COPY_LABELS.code.copy);
}

function codeWrapButton() {
  return `<button type="button" data-openwork-code-wrap="" class="select-none absolute right-11 top-2 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-background/95 text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="${escapeAttribute(t("chat.enable_word_wrap"))}" aria-pressed="false" title="${escapeAttribute(t("chat.enable_word_wrap"))}">${CODE_WRAP_ICON}</button>`;
}

function tableExpandButton(source: string) {
  return `<button type="button" data-openwork-table-expand="${escapeAttribute(source)}" class="select-none absolute right-1.5 top-1.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-background/95 text-muted-foreground opacity-0 shadow-sm transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/table:opacity-100 [@media(hover:none)]:opacity-100" aria-label="${escapeAttribute(t("chat.expand_table"))}" title="${escapeAttribute(t("chat.expand_table"))}">${TABLE_EXPAND_ICON}</button>`;
}

function chatCodeBlockContainer(html: string, shiki: boolean, command: string | null) {
  const shikiAttribute = shiki ? ` data-openwork-shiki="true"` : "";
  const runAttribute = command ? ` data-openwork-code-run="${escapeAttribute(command)}"` : "";

  return `<div data-openwork-code-block=""${shikiAttribute}${runAttribute} class="relative mt-4 mb-4 overflow-hidden rounded-[18px] border border-border/70 bg-gray-2/60 font-mono text-xs leading-6 text-foreground">${codeWrapButton()}${codeCopyButton()}${html}</div>`;
}

function chatCodeBlockHtml(text: string, lang: string | undefined) {
  return chatCodeBlockContainer(
    `<pre data-openwork-code-scroll="" class="overflow-x-auto px-4 pb-3 pt-11"><code${codeLanguageClass(lang)}>${escapeHtml(text)}</code></pre>`,
    false,
    runnableShellCommand(text, lang),
  );
}

function chatBlockquoteHtml(html: string, copyText: string | null) {
  const button = copyText === null ? "" : copyButton(`data-openwork-quote-copy="${escapeAttribute(copyText)}"`, COPY_LABELS.quote.copy);
  const padding = copyText === null ? "pr-4" : "pr-11";
  return `<blockquote data-openwork-quote="" class="relative mt-4 mb-4 rounded-r-lg border-l border-border bg-muted/40 py-1 pl-4 ${padding} italic text-muted-foreground">${button}${html}</blockquote>`;
}

function surfaceBlockquoteHtml(html: string) {
  return `<blockquote class="mt-4 mb-4 rounded-r-lg border-l border-dls-border bg-dls-hover/40 pl-4 italic text-muted-foreground">${html}</blockquote>`;
}

function surfaceCodeBlockHtml(text: string, lang: string | undefined) {
  return `<pre class="mt-4 mb-4 overflow-x-auto rounded-[18px] border border-dls-border/70 bg-gray-1/80 px-4 py-3 text-xs leading-6 text-muted-foreground"><code${codeLanguageClass(lang)}>${escapeHtml(text)}</code></pre>`;
}

function isMermaidLanguage(lang: string | undefined) {
  return lang?.trim().split(/\s+/)[0]?.toLowerCase() === "mermaid";
}

function mermaidBlockHtml(text: string, presentation: MarkdownPresentation) {
  const borderClass = presentation === "surface" ? "border-dls-border/70" : "border-border/70";
  const backgroundClass = presentation === "surface" ? "bg-gray-1/80" : "bg-gray-2/60";
  const buttonClass = "rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50";

  return `<div data-openwork-mermaid="" data-openwork-mermaid-state="source" aria-busy="false" class="mt-4 mb-4 overflow-hidden rounded-[18px] border ${borderClass} ${backgroundClass}"><div class="select-none flex min-h-10 items-center gap-2 border-b ${borderClass} px-3 py-2"><span class="me-auto text-xs font-medium text-muted-foreground">${escapeHtml(t("chat.mermaid_diagram"))}</span>`
    + `<div role="group" aria-label="${escapeAttribute(t("chat.diagram_view"))}" class="flex items-center gap-1"><button type="button" data-openwork-mermaid-view="rendered" class="${buttonClass}" aria-pressed="false" disabled>${escapeHtml(t("chat.diagram_rendered"))}</button><button type="button" data-openwork-mermaid-view="source" class="${buttonClass}" aria-pressed="true">${escapeHtml(t("chat.diagram_source_tab"))}</button><button type="button" data-openwork-mermaid-download="" class="${buttonClass}" aria-label="${escapeAttribute(t("chat.download_diagram_as_svg"))}" hidden>${escapeHtml(t("chat.download_svg"))}</button></div></div>`
    + `<div data-openwork-mermaid-rendered="" class="overflow-auto p-4 [&amp;&gt;svg]:mx-auto [&amp;&gt;svg]:h-auto [&amp;&gt;svg]:max-w-full" hidden></div><div data-openwork-mermaid-interactive="" hidden></div><pre data-openwork-mermaid-source="" class="overflow-x-auto p-4 text-xs leading-6 text-foreground"><code class="language-mermaid">${escapeHtml(text)}</code></pre><p data-openwork-mermaid-status="" class="select-none border-t ${borderClass} px-3 py-2 text-xs text-muted-foreground" aria-live="polite">${escapeHtml(t("chat.diagram_source"))}</p></div>`;
}

function parseShikiLanguage(lang: string) {
  const normalized = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return normalized in bundledLanguages ? normalized : "text";
}

export function hasFencedCodeBlock(text: string) {
  return /(^|\n)```/.test(text);
}

export function syncMarkdownImagePreviews(root: HTMLElement) {
  const previews = root.querySelectorAll("[data-openwork-image-preview]");

  for (const preview of previews) {
    if (!(preview instanceof HTMLElement)) continue;

    const image = preview.querySelector("img");
    if (!(image instanceof HTMLImageElement)) continue;

    image.style.maxHeight = `${MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT}px`;
    image.style.maxWidth = `${MARKDOWN_IMAGE_PREVIEW_MAX_WIDTH}px`;
  }
}

export function setCopyButtonState(button: HTMLButtonElement, copied: boolean) {
  const labels = button.hasAttribute("data-openwork-quote-copy") ? COPY_LABELS.quote : COPY_LABELS.code;
  const label = button.querySelector("[data-openwork-code-copy-label]");
  if (label) label.textContent = copied ? labels.copied : labels.copy;

  button.querySelector("[data-openwork-code-copy-icon]")?.toggleAttribute("hidden", copied);
  button.querySelector("[data-openwork-code-copy-check-icon]")?.toggleAttribute("hidden", !copied);

  button.title = copied ? t("composer.computer_setup_copied") : labels.copy;
  button.setAttribute("aria-label", copied ? labels.copied : labels.copy);
}

export function codeWrapClassStates(wrapped: boolean) {
  return {
    "overflow-x-auto": !wrapped,
    "overflow-x-hidden": wrapped,
    "whitespace-pre-wrap": wrapped,
    "break-words": wrapped,
  };
}

export function setCodeWrapButtonState(button: HTMLButtonElement, wrapped: boolean) {
  const codeBlock = button.closest("[data-openwork-code-block]");
  const pre = codeBlock?.querySelector("pre");

  for (const [className, enabled] of Object.entries(codeWrapClassStates(wrapped))) {
    for (const container of codeBlock?.querySelectorAll("[data-openwork-code-scroll]") ?? []) {
      container.classList.toggle(className, enabled);
    }
  }
  pre?.classList.toggle("whitespace-pre-wrap", wrapped);
  pre?.classList.toggle("break-words", wrapped);
  button.setAttribute("aria-pressed", String(wrapped));
  const label = wrapped ? t("chat.disable_word_wrap") : t("chat.enable_word_wrap");
  button.setAttribute("aria-label", label);
  button.title = label;
}

function sanitizeMarkdownHtml(value: string) {
  if (typeof DOMPurify.sanitize !== "function") {
    return value;
  }

  return DOMPurify.sanitize(value, {
    FORBID_ATTR: ["data-openwork-document-path"],
    ADD_TAGS: ["annotation", "semantics"],
    ADD_ATTR: [
      "controls",
      "playsinline",
      "preload",
      "checked",
      "class",
      "data-openwork-math-error",
      "data-openwork-code-block",
      "data-openwork-code-copy",
      "data-openwork-code-copy-check-icon",
      "data-openwork-code-copy-icon",
      "data-openwork-code-copy-label",
      "data-openwork-code-run",
      "data-openwork-code-scroll",
      "data-openwork-code-wrap",
      "aria-label",
      "aria-pressed",
      "data-openwork-image",
      "data-openwork-image-fallback",
      "data-openwork-image-preview",
      "data-openwork-inline-code-path",
      "data-openwork-link-href",
      "data-openwork-link-chevron",
      "data-openwork-quote",
      "data-openwork-quote-copy",
      "data-openwork-shiki",
      "data-openwork-table",
      "data-openwork-table-expand",
      "data-openwork-table-scroll",
      "decoding",
      "disabled",
      "hidden",
      "loading",
       "rel",
       "role",
       "start",
       "style",
       "tabindex",
       "target",
    ],
  });
}

function markdownProfileForPresentation(presentation: MarkdownPresentation): MarkdownProfile {
  if (presentation === "remote" || presentation === "remote-file-actions") {
    const fileActions = presentation === "remote-file-actions";
    return {
      ...markdownProfileForPresentation("chat"), rawHtmlMode: "shiki-only", linkPresentation: "simple", imagePresentation: "link",
      fileChips: fileActions ? "unified" : "none", inlineCodeMenu: fileActions,
    };
  }
  if (presentation === "surface") {
    return {
      rawHtmlMode: "shiki-only",
      headingClassName: (depth) => depth === 1
        ? "mt-5 mb-5 text-xl font-semibold"
        : depth === 2
          ? "mt-4 mb-4 text-lg font-semibold"
          : "mt-3 mb-3 text-base font-semibold",
      listClassName: (ordered) => ordered ? "mt-3 mb-3 list-decimal pl-6" : "mt-3 mb-3 list-disc pl-6",
      blockquoteHtml: surfaceBlockquoteHtml,
      codeBlockHtml: surfaceCodeBlockHtml,
      codeSpanClassName: "rounded-md bg-gray-2/70 px-1.5 py-0.5 font-mono text-sm text-foreground",
      linkPresentation: "simple",
      fileChips: "none",
      imagePresentation: "simple",
      tableHeaderClassName: "border border-dls-border bg-dls-hover p-2 text-left",
      tableCellClassName: "border border-dls-border p-2 align-top",
      tableExpandButton: false,
      shikiContainer: (html) => `<div data-openwork-shiki="true" class="mt-4 mb-4 overflow-x-auto rounded-[18px] border border-dls-border/70 bg-gray-1/80 p-4 text-xs leading-6">${html}</div>`,
      shikiTheme: { kind: "single", theme: "github-light" },
    };
  }

  return {
    rawHtmlMode: "passthrough",
    headingClassName: (depth) => depth === 1
      ? "font-semibold mt-5 mb-5 text-xl"
      : depth === 2
        ? "font-semibold mt-4 mb-4 text-lg"
        : "font-semibold mt-3 mb-3 text-base",
    listClassName: (ordered) => ordered ? "mt-3 mb-3 pl-6 list-decimal" : "mt-3 mb-3 pl-6 list-disc",
    blockquoteHtml: chatBlockquoteHtml,
    codeBlockHtml: chatCodeBlockHtml,
    codeSpanClassName: "rounded-md bg-gray-2/70 px-1.5 py-0.5 font-mono text-sm text-foreground",
    linkPresentation: "chat",
    fileChips: presentation === "chat" ? "legacy" : "unified",
    inlineCodeMenu: presentation === "chat-clientless-file-actions",
    imagePresentation: "chat",
    tableHeaderClassName: "border border-border p-2 bg-muted text-left",
    tableCellClassName: "border border-border p-2 align-top",
    tableExpandButton: true,
    shikiContainer: (html, token) => chatCodeBlockContainer(`<div data-openwork-code-scroll="" class="overflow-x-auto px-4 pb-3 pt-11">${html}</div>`, true, runnableShellCommand(token.text, token.lang)),
    shikiTheme: { kind: "dual", light: "github-light", dark: "github-dark" },
  };
}

function renderVideo(href: string, label: string, fallbackHtml: string, decode = true) {
  if (!/\.(?:mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(href)) return null;
  if (/^~[\\/]/.test(href)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^(?:https?|file):/i.test(href) && !/^[A-Za-z]:[\\/]/.test(href)) return null;
  const remote = /^https?:/i.test(href);
  const source = remote ? ` src="${escapeAttribute(safeHref(href))}"` : "";
  const fileLink = remote
    ? `href="${escapeAttribute(safeHref(href))}" target="_blank" rel="noopener noreferrer"`
    : `href="#" data-openwork-inline-code-path="${escapeAttribute(href)}" data-openwork-path-decode="${decode}"`;
  return `<span data-openwork-video-container=""><span data-openwork-video-loaded="" hidden><span data-openwork-video="" class="mt-3 mb-3 flex w-full max-w-lg flex-col items-start gap-1.5"><video data-openwork-video-path="${escapeAttribute(href)}" data-openwork-path-decode="${decode}"${source} controls playsinline preload="metadata" aria-label="${escapeAttribute(label)}" class="block max-h-80 w-full rounded-lg border border-border/70 bg-black"></video><a ${fileLink} class="text-sm text-indigo-10">${escapeHtml(label)}</a></span></span><span data-openwork-video-fallback="">${fallbackHtml}</span></span>`;
}

function fileActionsLabel(path: string) {
  return escapeAttribute(t("file_actions.actions_for_file", { name: localPathName(path) }));
}

function rendersChatMedia(profile: MarkdownProfile) {
  return profile.linkPresentation === "chat" && profile.imagePresentation === "chat";
}

function renderLink(profile: MarkdownProfile, href: string, title: string | null | undefined, text: string) {
  const html = renderLinkHtml(profile, href, title, text);
  return (rendersChatMedia(profile) ? renderVideo(href, href, html) : null) ?? html;
}

function renderLinkHtml(profile: MarkdownProfile, href: string, title: string | null | undefined, text: string) {
  const safe = escapeAttribute(safeHref(href));
  const titleAttr = title ? ` title="${escapeAttribute(title)}"` : "";

  const originalHref = escapeAttribute(href);
  if (profile.fileChips !== "none") {
    const isFilePath = !/^(https?|wss?|ftp|mailto|tel):/i.test(href);

    const fileReference = isFilePath && !href.trim().startsWith("#") ? parseLocalPathReference(href, { decode: true }) : null;
    if (isFilePath && !fileReference) {
      const directory = directoryReference(href, true);
      const context = directory ? ` data-openwork-directory-path="${escapeAttribute(directory)}"` : "";
      return `<span${titleAttr}${context}>${text}</span>`;
    }

    if (isFilePath && fileReference) {
      const fileLabel = profile.fileChips === "legacy" ? t("file_actions.open_with") : fileActionsLabel(fileReference.path);
      const fileHref = profile.imagePresentation === "link" ? "#" : safe;
      const fileIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="select-none shrink-0 text-muted-foreground"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v5h5"/></svg>`;
      const chevron = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-muted-foreground"><path d="m6 9 6 6 6-6"/></svg>`;

      return `<span class="inline-flex items-stretch overflow-hidden rounded-md border border-border/60 bg-muted/40 text-xs font-medium text-foreground align-middle"><a href="${fileHref}" data-openwork-link-href="${originalHref}"${titleAttr} target="_blank" rel="noreferrer noopener" class="inline-flex items-center gap-1 px-1.5 py-0.5 no-underline transition-colors hover:bg-muted">${fileIcon}${text}</a><button type="button" data-openwork-link-chevron="${originalHref}" class="select-none inline-flex items-center border-l border-border/60 px-1 transition-colors hover:bg-muted" aria-label="${fileLabel}">${chevron}</button></span>`;
    }
  }

  if (rendersChatMedia(profile)) {
    const favicon = faviconUrlForHref(href);
    const faviconHtml = favicon
      ? `<img src="${escapeAttribute(favicon)}" alt="" aria-hidden="true" loading="lazy" decoding="async" class="select-none me-1 inline-block size-3.5 rounded-[3px] align-[-2px]" />`
      : "";

    return `<a href="${safe}" data-openwork-link-href="${originalHref}"${titleAttr} target="_blank" rel="noreferrer noopener" class="text-indigo-10 no-underline transition-colors hover:text-indigo-8">${faviconHtml}${text}</a>`;
  }

  return `<a href="${safe}"${titleAttr} target="_blank" rel="noreferrer noopener" class="text-indigo-10 no-underline transition-colors hover:text-indigo-8">${text}</a>`;
}

function renderImage(profile: MarkdownProfile, href: string, title: string | null | undefined, text: string) {
  if (profile.imagePresentation === "link") return renderLinkHtml(profile, href, title, escapeHtml(text || href));
  const video = rendersChatMedia(profile) ? renderVideo(href, href, renderLinkHtml(profile, href, title, escapeHtml(text || href))) : null;
  if (video) return video;
  const safe = escapeAttribute(safeHref(href));
  const titleAttr = title ? ` title="${escapeAttribute(title)}"` : "";

  if (profile.imagePresentation === "chat") {
    const fallback = renderLinkHtml(profile, href, title, escapeHtml(text || href));
    if (!/^https?:/i.test(href.trim())) {
      if (!parseLocalPathReference(href, { decode: true })) return fallback;
      return `<span data-openwork-image=""><span data-openwork-image-loaded="" hidden><button type="button" data-openwork-image-preview="" class="mt-4 mb-4 inline-block max-w-full cursor-zoom-in align-top text-left transition-opacity hover:opacity-90" aria-label="Expand ${escapeAttribute(text)}"><img data-openwork-image-path="${escapeAttribute(href)}" data-openwork-path-decode="true" alt="${escapeAttribute(text)}"${titleAttr} decoding="async" class="block h-auto w-auto rounded-lg border border-border/70 object-contain" style="max-height: ${MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT}px; max-width: ${MARKDOWN_IMAGE_PREVIEW_MAX_WIDTH}px"></button></span><span data-openwork-image-fallback="">${fallback}</span></span>`;
    }
    return `<span data-openwork-image=""><button type="button" data-openwork-image-preview="" class="mt-4 mb-4 inline-block max-w-full cursor-zoom-in align-top text-left transition-opacity hover:opacity-90" aria-label="Expand ${escapeAttribute(text)}"><img src="${safe}" alt="${escapeAttribute(text)}"${titleAttr} loading="lazy" decoding="async" class="block h-auto w-auto rounded-lg border border-border/70 object-contain" style="max-height: ${MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT}px; max-width: ${MARKDOWN_IMAGE_PREVIEW_MAX_WIDTH}px"></button><span data-openwork-image-fallback="" hidden>${fallback}</span></span>`;
  }

  return `<img src="${safe}" alt="${escapeAttribute(text)}"${titleAttr} loading="lazy" decoding="async" class="mt-4 mb-4 max-w-full rounded-[18px] border border-dls-border/70">`;
}

function createMarkedOptions(profile: MarkdownProfile, presentation: MarkdownPresentation, isAsync: boolean, resolveReference?: ResolveSessionReference, unsafeReferenceTokens = new WeakSet<object>(), generatedHtmlTokens = new WeakSet<object>()) {
  let suppressReferences = 0;
  let quoteDepth = 0;
  const withoutReferences = (render: () => string) => {
    suppressReferences++;
    try { return render(); } finally { suppressReferences--; }
  };
  const inline = (tokens: Token[], render: () => string) => containsInlineHtml(tokens) ? withoutReferences(render) : render();
  return {
    async: isAsync,
    breaks: presentation !== "surface",
    gfm: true,
    pedantic: false,
    silent: true,
    hooks: {
      processAllTokens(tokens) {
        if (resolveReference) markUnsafeReferenceTokens(tokens, unsafeReferenceTokens);
        return tokens;
      },
    },
    renderer: {
      html(token) {
        const { text } = token;
        if (generatedHtmlTokens.has(token)) return text;
        return profile.rawHtmlMode === "shiki-only" && !text.includes('data-openwork-shiki="true"') ? "" : stripSessionReferenceAttributes(text);
      },
      paragraph({ tokens }) {
        return `<p class="mt-3 mb-3 leading-relaxed">${inline(tokens, () => this.parser.parseInline(tokens))}</p>`;
      },
      heading({ tokens, depth }) {
        return `<h${depth} class="${profile.headingClassName(depth)}">${inline(tokens, () => this.parser.parseInline(tokens))}</h${depth}>`;
      },
      list(token) {
        const tag = token.ordered ? "ol" : "ul";
        const start = token.ordered && typeof token.start === "number" && token.start !== 1
          ? ` start="${token.start}"`
          : "";
        return `<${tag}${start} class="${profile.listClassName(token.ordered)}">${token.items.map((item) => this.listitem(item)).join("")}</${tag}>`;
      },
      listitem(item) {
        return `<li class="mt-1 mb-1">${this.parser.parse(item.tokens)}</li>`;
      },
      blockquote({ tokens, text }) {
        quoteDepth++;
        let html: string;
        try { html = this.parser.parse(tokens); } finally { quoteDepth--; }
        return profile.blockquoteHtml(html, quoteDepth === 0 ? text.trim() : null);
      },
      code({ text, lang }) {
        if (isMermaidLanguage(lang)) return mermaidBlockHtml(text, presentation);
        return profile.codeBlockHtml(text, lang);
      },
      text(token) {
        const tokens = token.type === "text" ? token.tokens : undefined;
        if (tokens) return inline(tokens, () => this.parser.parseInline(tokens));
        return resolveReference && !suppressReferences && !unsafeReferenceTokens.has(token) ? renderSessionReferenceText(token, resolveReference) : false;
      },
      codespan(token) {
        const { text } = token;
        const reference = !suppressReferences && !unsafeReferenceTokens.has(token) ? resolveReference?.(text) : undefined;
        if (reference) return sessionReferenceHtml(reference);
        const path = profile.fileChips !== "none" && !suppressReferences ? inlineCodeArtifactPath(text) : null;
        const pathAttributes = path
          ? ` data-openwork-inline-code-path="${escapeAttribute(path)}" role="button" tabindex="0"${profile.inlineCodeMenu
            ? ` aria-haspopup="menu" aria-label="${fileActionsLabel(path)}"`
            : ` aria-label="Open ${escapeAttribute(path)}"`}`
          : "";
        const pathClassName = path ? " cursor-pointer transition-colors hover:bg-gray-3/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" : "";
        const html = `<code${pathAttributes} class="${profile.codeSpanClassName}${pathClassName}">${escapeHtml(text)}</code>`;
        return (path && !profile.inlineCodeMenu && rendersChatMedia(profile) ? renderVideo(path, path, html, false) : null) ?? html;
      },
      del({ raw, tokens }) {
        if (!raw.startsWith("~~")) {
          return escapeHtml(raw);
        }

        return `<del>${inline(tokens, () => this.parser.parseInline(tokens))}</del>`;
      },
      link(token) {
        const { href, title, tokens } = token;
        if (resolveReference && parseSessionReference(href)) {
          const reference = !suppressReferences && !unsafeReferenceTokens.has(token) ? resolveReference(href) : undefined;
          if (reference) return sessionReferenceHtml(reference);
          const label = this.parser.parseInline(tokens, new TextRenderer());
          return `<span title="${escapeAttribute(t("chat.task_reference_unavailable"))}">${new Renderer().text({ type: "text", raw: label, text: label })}</span>`;
        }
        return withoutReferences(() => renderLink(profile, href, title, this.parser.parseInline(tokens)));
      },
      image({ href, title, text }) {
        return renderImage(profile, href, title, text);
      },
      table(token) {
        const header = token.header.map((cell) => this.tablecell({ ...cell, header: true })).join("");
        const body = token.rows.map((row) => this.tablerow({ text: row.map((cell) => this.tablecell(cell)).join("") })).join("");

        const table = `<table class="w-full border-collapse"><thead>${this.tablerow({ text: header })}</thead><tbody>${body}</tbody></table>`;
        if (!profile.tableExpandButton) return `<div data-openwork-table-scroll="" class="mt-4 mb-4 overflow-x-auto overscroll-x-contain">${table}</div>`;
        return `<div data-openwork-table="" class="group/table relative mt-4 mb-4">${tableExpandButton(token.raw.trim())}<div data-openwork-table-scroll="" class="overflow-x-auto overscroll-x-contain">${table}</div></div>`;
      },
      tablerow({ text }) {
        return `<tr>${text}</tr>`;
      },
      tablecell({ tokens, header, align }) {
        const tag = header ? "th" : "td";
        const className = header ? profile.tableHeaderClassName : profile.tableCellClassName;

        return `<${tag}${alignAttribute(align)} class="${className}">${inline(tokens, () => this.parser.parseInline(tokens))}</${tag}>`;
      },
      hr() {
        return `<hr class="mt-6 mb-6 border-none h-px bg-gray-4">`;
      },
    },
  } satisfies ConstructorParameters<typeof Marked<string, string>>[0];
}

function markdownTransformers() {
  return [
    transformerNotationDiff({ matchAlgorithm: "v3" }),
    transformerNotationHighlight({ matchAlgorithm: "v3" }),
    transformerNotationWordHighlight({ matchAlgorithm: "v3" }),
    transformerNotationFocus({ matchAlgorithm: "v3" }),
    transformerNotationErrorLevel({ matchAlgorithm: "v3" }),
    transformerMetaHighlight(),
    transformerMetaWordHighlight(),
  ];
}

function isCodeToken(token: Token): token is Tokens.Code {
  return token.type === "code" && "text" in token && typeof token.text === "string";
}

async function highlightedCodeHtml(
  token: Tokens.Code,
  profile: MarkdownProfile,
) {
  const [rawLanguage = "text", ...props] = token.lang?.split(" ") ?? [];
  const language = parseShikiLanguage(rawLanguage);
  const html = profile.shikiTheme.kind === "dual"
    ? await codeToHtml(token.text, {
      lang: language,
      meta: { __raw: props.join(" ") },
      themes: {
        light: profile.shikiTheme.light,
        dark: profile.shikiTheme.dark,
      },
      transformers: markdownTransformers(),
    })
    : await codeToHtml(token.text, {
      lang: language,
      meta: { __raw: props.join(" ") },
      theme: profile.shikiTheme.theme,
      transformers: markdownTransformers(),
    });

  return profile.shikiContainer(html, token);
}

function highlightedCodeExtension(profile: MarkdownProfile, generatedHtmlTokens: WeakSet<object>): MarkedExtension<string, string> {
  return {
    async: true,
    async walkTokens(token) {
      if (!isCodeToken(token) || isMermaidLanguage(token.lang)) return;
      const html = await highlightedCodeHtml(token, profile);
      Object.assign(token, { type: "html", block: true, text: `${html}\n` });
      generatedHtmlTokens.add(token);
    },
  };
}

function createMarkdownParsers(presentation: MarkdownPresentation, resolveReference?: ResolveSessionReference) {
  const profile = markdownProfileForPresentation(presentation);
  const unsafeReferenceTokens = new WeakSet<object>();
  const generatedHtmlTokens = new WeakSet<object>();
  const markdownParser = new Marked<string, string>(createMarkedOptions(profile, presentation, false, resolveReference, unsafeReferenceTokens)).use(
    emojiShortcodes(),
    markdownMath(),
  );
  const highlightedMarkdownParser = new Marked<string, string>(createMarkedOptions(profile, presentation, true, resolveReference, new WeakSet<object>(), generatedHtmlTokens)).use(
    emojiShortcodes(),
    markdownMath(),
    highlightedCodeExtension(profile, generatedHtmlTokens),
  );

  return { markdownParser, highlightedMarkdownParser, unsafeReferenceTokens };
}

const chatParsers = {
  chat: createMarkdownParsers("chat"),
  "chat-file-actions": createMarkdownParsers("chat-file-actions"),
  "chat-clientless-file-actions": createMarkdownParsers("chat-clientless-file-actions"),
};
const surfaceParsers = createMarkdownParsers("surface");
const remoteParsers = createMarkdownParsers("remote");
const remoteFileActionParsers = createMarkdownParsers("remote-file-actions");

const referenceParsers = new WeakMap<ResolveSessionReference, Map<MarkdownPresentation, ReturnType<typeof createMarkdownParsers>>>();
function parsersForPresentation(presentation: MarkdownPresentation, resolveReference?: ResolveSessionReference) {
  if (presentation === "surface") return surfaceParsers;
  if (presentation === "remote") return remoteParsers;
  if (presentation === "remote-file-actions") return remoteFileActionParsers;
  if (!resolveReference) return chatParsers[presentation];
  let variants = referenceParsers.get(resolveReference);
  if (!variants) {
    variants = new Map();
    referenceParsers.set(resolveReference, variants);
  }
  let parsers = variants.get(presentation);
  if (!parsers) {
    parsers = createMarkdownParsers(presentation, resolveReference);
    variants.set(presentation, parsers);
  }
  return parsers;
}

export function renderMarkdownHtml(text: string, presentation: MarkdownPresentation = "chat", resolveReference?: ResolveSessionReference) {
  if (!text.trim()) {
    return "";
  }

  const { markdownParser } = parsersForPresentation(presentation, resolveReference);
  return sanitizeMarkdownHtml(markdownParser.parse(text, { async: false }));
}

const SOURCE_DOCUMENT_DIR = /^(?:docs?|documentation|src|tests?|__tests__|packages|node_modules|scripts|vendor)$/i;
const SOURCE_DOCUMENT_NAME = /^(?:readme|agents|claude|gemini|changelog|changes|contributing|code[-_]of[-_]conduct|security|license|design|architecture)(?:[._-]|$)/i;
const DOCUMENT_OUTPUT_DIR = /^(?:reports?|deliverables?|outputs?|artifacts?|exports?)\//i;

export function isDocumentOutputPath(path: string): boolean {
  return DOCUMENT_OUTPUT_DIR.test(path);
}

function workspaceLinkPath(href: string, extension: RegExp): string[] | null {
  let path: string;
  try {
    path = decodeURIComponent(href).replace(/^\.\//, "");
  } catch {
    return null;
  }
  if (path.length > 512 || !extension.test(path) || /[%\\:?#<>|"*\u0000-\u001f\u007f]/.test(path)) return null;
  const segments = path.split("/");
  if (segments.some((part) => !part || part !== part.trim() || /^[.~]/.test(part) || part.endsWith("."))) return null;
  return segments;
}

export function workspaceDocumentLinkPath(href: string): string | null {
  const segments = workspaceLinkPath(href, /\.(?:md|markdown)$/i);
  const name = segments?.at(-1);
  if (!segments || !name) return null;
  if (segments.slice(0, -1).some((part) => SOURCE_DOCUMENT_DIR.test(part)) || SOURCE_DOCUMENT_NAME.test(name)) return null;
  return segments.join("/");
}

export function workspaceImageLinkPath(href: string): string | null {
  return workspaceLinkPath(href, /\.(?:png|jpe?g|gif|webp|avif)$/i)?.join("/") ?? null;
}

export function workspaceDocumentLinks(source: string): ReadonlyMap<string, string> {
  const { markdownParser } = chatParsers.chat;
  const links = new Map<string, string>();
  markdownParser.walkTokens(markdownParser.lexer(source), (token) => {
    if (token.type !== "link" || !token.raw.startsWith("[")) return;
    const path = workspaceDocumentLinkPath(token.href);
    if (path) links.set(token.href, path);
  });
  return links;
}

export type MarkdownBlockHtml = { readonly __html: string };

export type StreamingMarkdownRenderer = {
  render: (text: string) => MarkdownBlockHtml[];
  reset: () => void;
};

type StreamingMarkdownState = {
  source: string;
  tokens: Token[];
  blocks: MarkdownBlockHtml[];
};

const STREAMING_RELEX_TAIL = 2;

function hasReferenceDefinition(tokens: Token[]) {
  return tokens.some((token) => token.type === "def");
}

export function createStreamingMarkdownRenderer(presentation: MarkdownPresentation = "chat", resolveReference?: ResolveSessionReference): StreamingMarkdownRenderer {
  const { markdownParser, unsafeReferenceTokens } = parsersForPresentation(presentation, resolveReference);
  let state: StreamingMarkdownState | null = null;

  const renderBlock = (token: Token): MarkdownBlockHtml => ({
    __html: sanitizeMarkdownHtml(markdownParser.parser([token])),
  });

  const renderAll = (source: string, previous: StreamingMarkdownState | null): StreamingMarkdownState => {
    const tokens = markdownParser.lexer(source);
    if (resolveReference) markUnsafeReferenceTokens(tokens, unsafeReferenceTokens);
    const htmlScopeChanged = resolveReference && (containsInlineHtml(tokens) || (previous && containsInlineHtml(previous.tokens)));
    const reusable = previous && !htmlScopeChanged && !hasReferenceDefinition(tokens) && !hasReferenceDefinition(previous.tokens)
      ? previous
      : null;
    const blocks = tokens.map((token, index) => {
      const priorToken = reusable?.tokens[index];
      const priorBlock = reusable?.blocks[index];
      return priorToken && priorBlock && priorToken.raw === token.raw ? priorBlock : renderBlock(token);
    });
    return { source, tokens, blocks };
  };

  const renderAppended = (source: string, previous: StreamingMarkdownState): StreamingMarkdownState | null => {
    const keep = previous.tokens.length - STREAMING_RELEX_TAIL;
    if (keep <= 0 || hasReferenceDefinition(previous.tokens)) return null;

    let offset = 0;
    for (const token of previous.tokens.slice(0, keep)) offset += token.raw.length;
    const tail = markdownParser.lexer(source.slice(offset));
    if (hasReferenceDefinition(tail) || (resolveReference && (containsInlineHtml(tail) || containsInlineHtml(previous.tokens)))) return null;

    return {
      source,
      tokens: [...previous.tokens.slice(0, keep), ...tail],
      blocks: [...previous.blocks.slice(0, keep), ...tail.map(renderBlock)],
    };
  };

  return {
    render(text) {
      const source = text.replace(/\r\n|\r/g, "\n");
      if (state?.source === source) return state.blocks;

      const appended = state && source.startsWith(state.source) ? renderAppended(source, state) : null;
      state = appended ?? renderAll(source, state);
      return state.blocks;
    },
    reset() {
      state = null;
    },
  };
}

export async function renderHighlightedMarkdownHtml(text: string, presentation: MarkdownPresentation = "chat", resolveReference?: ResolveSessionReference) {
  const { highlightedMarkdownParser } = parsersForPresentation(presentation, resolveReference);
  const html = await highlightedMarkdownParser.parse(text, { async: true });
  return sanitizeMarkdownHtml(html);
}
