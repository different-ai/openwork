import type { MarkdownMediaLink } from "@/components/markdown/markdown";

const VIDEO = /\.(?:mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i;
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const REMOTE = /^https?:/i;
const OTHER_SCHEME = /^(?!file:)[a-z][a-z0-9+.-]+:/i;

function mediaName(href: string): string {
  const path = href.replace(/[?#].*$/, "");
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function mediaKind(href: string): MarkdownMediaLink["kind"] | null {
  if (!REMOTE.test(href) && OTHER_SCHEME.test(href)) return null;
  if (VIDEO.test(href)) return "video";
  return IMAGE.test(href) && !REMOTE.test(href) ? "image" : null;
}

export function collectChatMediaLinks(root: HTMLElement): MarkdownMediaLink[] {
  const embedded = new Set(Array.from(root.querySelectorAll<HTMLElement>("img[data-openwork-image-path]"), (image) => image.dataset.openworkImagePath));
  return Array.from(root.querySelectorAll<HTMLElement>("a[data-openwork-link-href]")).flatMap((anchor) => {
    const href = anchor.dataset.openworkLinkHref ?? "";
    const kind = mediaKind(href);
    return kind && !embedded.has(href) ? [{ href, name: mediaName(href), kind, anchor }] : [];
  });
}
