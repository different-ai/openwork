import { enhanceNearViewport } from "@/components/markdown/near-viewport";
import { workspaceImageLinkPath } from "@/components/markdown/markdown-primitive";

const MAX_THUMBNAILS = 6;

function fileEntry(item: Element): HTMLElement | null {
  const holder = item.children.length === 1 && item.firstElementChild?.tagName === "P" ? item.firstElementChild : item;
  const entry = holder.children.length === 1 ? holder.firstElementChild : null;
  if (!(entry instanceof HTMLElement) || holder.textContent?.trim() !== entry.textContent?.trim()) return null;
  return entry.querySelector(":scope > button[data-openwork-link-chevron]") ? entry : null;
}

export function presentFileLists(root: HTMLElement, loadImage: (path: string) => Promise<string | null>) {
  let cancelled = false;
  const undo: (() => void)[] = [];
  const images: HTMLElement[] = [];
  for (const list of root.querySelectorAll("ul, ol")) {
    const items = [...list.children];
    if (!items.length || !items.every((item) => item.tagName === "LI" && fileEntry(item))) continue;
    list.setAttribute("data-openwork-file-list", "");
    undo.push(() => list.removeAttribute("data-openwork-file-list"));
    for (const item of items) {
      const link = item.querySelector<HTMLElement>("a[data-openwork-link-href]");
      if (link && images.length < MAX_THUMBNAILS && workspaceImageLinkPath(link.dataset.openworkLinkHref ?? "")) images.push(link);
    }
  }
  const stopObserving = enhanceNearViewport(images, (link) => {
    const path = workspaceImageLinkPath(link.dataset.openworkLinkHref ?? "");
    if (path) void loadImage(path).then((url) => {
      const item = link.closest("li");
      if (!url || cancelled || !item || !link.isConnected) return;
      const image = document.createElement("img");
      const remove = () => {
        image.remove();
        item.removeAttribute("data-openwork-file-tile");
      };
      image.alt = "";
      image.decoding = "async";
      image.dataset.openworkFileThumbnail = "";
      image.addEventListener("click", () => link.click());
      image.addEventListener("error", remove, { once: true });
      image.src = url;
      link.before(image);
      item.setAttribute("data-openwork-file-tile", "");
      undo.push(remove);
    }).catch(() => {});
  });
  return () => {
    cancelled = true;
    stopObserving();
    for (const step of undo) step();
  };
}
