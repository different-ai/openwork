import { isElectronRuntime } from "@/app/utils";

export function getElectronBrowser() {
  if (!isElectronRuntime()) {
    return null;
  }

  return window.__OPENWORK_ELECTRON__?.browser ?? null;
}

export function getNativeMenuPoint(
  el: HTMLElement | null,
  point?: { clientX: number; clientY: number },
) {
  if (point) {
    return { x: point.clientX, y: point.clientY };
  }

  if (!el) {
    return undefined;
  }

  const rect = el.getBoundingClientRect();

  return {
    x: rect.left + 8,
    y: rect.bottom + 4,
  };
}

type BrowserOccluderBounds = { x: number; y: number; width: number; height: number };

function isShownOverlay(overlay: Element): overlay is HTMLElement {
  const OwnHTMLElement = overlay.ownerDocument.defaultView?.HTMLElement ?? HTMLElement;
  return overlay instanceof OwnHTMLElement && overlay.getAttribute("aria-hidden") !== "true" && overlay.getClientRects().length > 0;
}

function overlapsBounds(overlay: HTMLElement, bounds: BrowserOccluderBounds | null) {
  if (!bounds) return false;
  const rect = overlay.getBoundingClientRect();
  return rect.right > bounds.x && rect.left < bounds.x + bounds.width
    && rect.bottom > bounds.y && rect.top < bounds.y + bounds.height;
}

export function hasNativeBrowserOccluder({ bounds, exclude, doc, extendedOccluders = false }: {
  bounds: BrowserOccluderBounds | null;
  exclude?: Element | null;
  doc: Document;
  extendedOccluders?: boolean;
}) {
  const dialogs = extendedOccluders ? '[role="dialog"], [role="alertdialog"], dialog[open]' : '[role="dialog"], [role="alertdialog"]';
  const OwnHTMLElement = doc.defaultView?.HTMLElement ?? HTMLElement;
  for (const overlay of doc.querySelectorAll(dialogs)) {
    if (overlay === exclude || !(overlay instanceof OwnHTMLElement)) continue;
    if (extendedOccluders ? isShownOverlay(overlay) : overlay.offsetParent !== null || overlay.getClientRects().length > 0) return true;
  }
  const overlays = extendedOccluders ? '[role="menu"], [role="listbox"], [role="tooltip"]' : '[role="menu"]';
  for (const overlay of doc.querySelectorAll(overlays)) {
    const isMenu = overlay.getAttribute("role") === "menu";
    if ((isMenu || !exclude?.contains(overlay)) && isShownOverlay(overlay) && overlapsBounds(overlay, bounds)) return true;
  }
  return false;
}
