const MAX_PASTE_LENGTH = 1_000_000;
const NON_CONTENT = "script, style, noscript, template";
const BOILERPLATE = 'nav, footer, [role="navigation"], [aria-hidden="true"]';

export function safePasteLink(href: string): string | null {
  const value = href.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;
    if (url.protocol === "mailto:" && !url.pathname) return null;
    return value;
  } catch {
    return null;
  }
}

function hidden(element: Element): boolean {
  let depth = 0;
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (++depth > 128 || current.matches(`${NON_CONTENT}, [hidden], [inert]`)) return true;
    if (current instanceof HTMLElement || current instanceof SVGElement) {
      const style = current.style;
      if (style.display === "none" || ["hidden", "collapse"].includes(style.visibility) ||
        Number.parseFloat(style.opacity) === 0 || Number.parseFloat(style.fontSize) === 0 ||
        style.getPropertyValue("content-visibility") === "hidden") return true;
    }
  }
  return false;
}

function compact(text: string) {
  return text.replace(/\s/g, "");
}

function escapeLabel(label: string) {
  return label.replace(/[\\[\]]/g, "\\$&");
}

function escapePasteUrl(url: string) {
  return url.replace(/[\s()<>"\\]/g, (character) => encodeURIComponent(character).replace(/[()]/g, (bracket) => bracket === "(" ? "%28" : "%29"));
}

function sameUrl(label: string, url: string) {
  const normalize = (value: string) => value.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  return normalize(label) === normalize(url);
}

function validMarkdownLinkBoundary(text: string, start: number, label: string): boolean {
  if (text[start - 1] === "!" || /\n\s*\n/.test(label)) return false;
  let slashes = 0;
  for (let index = start - 1; index >= 0 && text[index] === "\\"; index--) slashes++;
  return slashes % 2 === 0;
}

export function restoreHtmlPasteLinks({ plainText, html }: { plainText: string; html: string }) {
  const fallback = { text: plainText, restoredLinkCount: 0 };
  if (!plainText || !html || html.length > MAX_PASTE_LENGTH || plainText.length > MAX_PASTE_LENGTH || typeof DOMParser === "undefined") return fallback;
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const anchors = doc.body.querySelectorAll("a[href]");
    if (!anchors.length) return fallback;
    const fullPage = Boolean(doc.querySelector("main, article")) && anchors.length > 20;
    const spans = new Map<Element, { start: number; end: number }>();
    let source = "";
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (parent && !hidden(parent)) {
        const content = compact(node.textContent ?? "");
        const start = source.length;
        source += content;
        const anchor = parent.closest("a[href]");
        if (anchor && content) {
          const existing = spans.get(anchor);
          spans.set(anchor, { start: existing?.start ?? start, end: source.length });
        }
      }
      node = walker.nextNode();
    }
    if (source !== compact(plainText)) return fallback;
    const positions: number[] = [];
    for (let index = 0; index < plainText.length; index++) {
      if (!/\s/.test(plainText[index])) positions.push(index);
    }
    const selectionRegion = doc.body.querySelector(BOILERPLATE);
    const onlyRegion = selectionRegion && compact(selectionRegion.textContent ?? "") === source;
    const parts: string[] = [];
    let cursor = 0;
    let restoredLinkCount = 0;
    for (const anchor of anchors) {
      const span = spans.get(anchor);
      if (!span || anchor.closest("code, pre") || hidden(anchor)) continue;
      if (fullPage && !onlyRegion && anchor.closest(BOILERPLATE)) continue;
      const url = safePasteLink(anchor.getAttribute("href") ?? "");
      if (!url) continue;
      const start = positions[span.start];
      const end = positions[span.end - 1] + 1;
      const label = plainText.slice(start, end);
      if (start < cursor || !validMarkdownLinkBoundary(plainText, start, label)) continue;
      if (!/[\p{L}\p{N}]/u.test(label) || sameUrl(label, url)) continue;
      parts.push(plainText.slice(cursor, start), `[${escapeLabel(label)}](${escapePasteUrl(url)})`);
      cursor = end;
      restoredLinkCount++;
    }
    parts.push(plainText.slice(cursor));
    return { text: parts.join(""), restoredLinkCount };
  } catch {
    return fallback;
  }
}

export function isPasteInsideCode(text: string, offset: number): boolean {
  let fence = "";
  let inline = 0;
  const prefix = text.slice(0, offset);
  for (const line of prefix.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker && !inline) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
      continue;
    }
    if (fence) continue;
    for (const match of line.matchAll(/\\.|`+/g)) {
      if (match[0][0] !== "`") continue;
      if (!inline) inline = match[0].length;
      else if (inline === match[0].length) inline = 0;
    }
  }
  return Boolean(fence || inline);
}

export function parseUserMarkdownLinks(text: string) {
  const links: { start: number; end: number; label: string; url: string }[] = [];
  const pattern = /(?<!!)\[((?:\\.|[^\]\\])+)\]\(([^()\s<>]+)\)/g;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const url = safePasteLink(match[2]);
    if (!url || !validMarkdownLinkBoundary(text, start, match[1]) || isPasteInsideCode(text, start)) continue;
    links.push({ start, end: start + match[0].length, label: match[1].replace(/\\([\\[\]])/g, "$1"), url });
  }
  return links;
}

export function isHtmlTextPaste(clipboard: DataTransfer): boolean {
  if (!clipboard.getData("text/plain").trim() || !clipboard.getData("text/html")) return false;
  return clipboard.getData("text/uri-list").split(/\r?\n/)
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
    .every((line) => safePasteLink(line) !== null);
}

export function isOfficeTextPaste(clipboard: DataTransfer): boolean {
  return Boolean(clipboard.getData("text/plain").trim() && clipboard.types.includes("text/rtf") &&
    clipboard.files.length > 0 && Array.from(clipboard.files).every((file) => file.type.startsWith("image/")));
}
