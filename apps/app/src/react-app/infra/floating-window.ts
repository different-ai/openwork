import { isElectronRuntime } from "@/app/lib/runtime-env";

const FLOATING_VIEW_PREFIX = "openwork-floating-";
const EDGE = 16;
const CASCADE = 32;

type WindowPlacement = { left: number; top: number; width: number; height: number };
const placements = new Map<string, WindowPlacement>();

export function canFloat() {
  return isElectronRuntime() && /\bElectron\//.test(navigator.userAgent);
}

function firstPlacement(width: number, height: number): WindowPlacement {
  return {
    left: Math.round(window.screenX + CASCADE),
    top: Math.round(window.screenY + CASCADE),
    width: Math.min(width, window.screen.availWidth - EDGE * 2),
    height: Math.min(height, window.screen.availHeight - EDGE * 2),
  };
}

function screenCorner(width: number, height: number): WindowPlacement {
  const { screen } = window;
  const origin = (key: "availLeft" | "availTop") => Number(Reflect.get(screen, key)) || 0;
  return { left: origin("availLeft") + screen.availWidth - width - EDGE, top: origin("availTop") + EDGE, width, height };
}

function mirrorDocument(source: Document, target: Document) {
  let copies: Node[] = [];
  let frame: number | null = null;
  const copyStyles = () => {
    frame = null;
    for (const node of copies) node.parentNode?.removeChild(node);
    copies = [];
    for (const node of source.head.querySelectorAll("link[rel~='stylesheet'], style")) {
      let copy: HTMLElement;
      if (node instanceof HTMLLinkElement) {
        const link = target.createElement("link");
        link.rel = "stylesheet";
        link.href = node.href;
        copy = link;
      } else {
        copy = target.createElement("style");
        copy.textContent = node.textContent;
      }
      target.head.appendChild(copy);
      copies.push(copy);
    }
  };
  const view = target.defaultView;
  const fitChrome = () => {
    const zoom = view && view.innerWidth > 0 ? view.outerWidth / view.innerWidth : 1;
    target.documentElement.style.setProperty("--window-zoom", String(Math.round(zoom * 100) / 100 || 1));
  };
  const copyRoot = () => {
    const from = source.documentElement;
    const to = target.documentElement;
    for (const name of to.getAttributeNames()) if (!from.hasAttribute(name)) to.removeAttribute(name);
    for (const name of from.getAttributeNames()) to.setAttribute(name, from.getAttribute(name) ?? "");
    to.removeAttribute("data-window-fullscreen");
    fitChrome();
  };
  copyStyles();
  copyRoot();
  const styles = new MutationObserver(() => {
    if (frame === null) frame = source.defaultView?.requestAnimationFrame(copyStyles) ?? null;
  });
  styles.observe(source.head, { childList: true, subtree: true, characterData: true });
  const root = new MutationObserver(copyRoot);
  root.observe(source.documentElement, { attributes: true });
  view?.addEventListener("resize", fitChrome);
  return () => {
    view?.removeEventListener("resize", fitChrome);
    styles.disconnect();
    root.disconnect();
    if (frame !== null) source.defaultView?.cancelAnimationFrame(frame);
  };
}

export function openFloatingWindow({ name, title, width, height, placementKey = name, remember = true, prepare, onReady, onClosed }: {
  remember?: boolean;
  name: string;
  title: string;
  width: number;
  height: number;
  placementKey?: string;
  prepare?: (document: Document) => Promise<void>;
  onReady: (container: HTMLElement) => void;
  onClosed: () => void;
}): (() => void) | null {
  if (!canFloat()) return null;
  const { left, top, width: w, height: h } = remember ? placements.get(placementKey) ?? firstPlacement(width, height) : screenCorner(width, height);
  const popup = window.open("about:blank", `${FLOATING_VIEW_PREFIX}${name}`, `popup,width=${w},height=${h},left=${left},top=${top}`);
  if (!popup) return null;
  let stopMirror: (() => void) | undefined;
  let disposed = false;
  const savePlacement = () => remember && placements.set(placementKey, { left: popup.screenX, top: popup.screenY, width: popup.outerWidth, height: popup.outerHeight });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.clearInterval(watch);
    stopMirror?.();
    if (!popup.closed) {
      savePlacement();
      popup.close();
    }
  };
  const returnToOpener = () => {
    if (disposed) return;
    dispose();
    onClosed();
  };
  const watch = window.setInterval(() => {
    if (popup.closed) returnToOpener();
    else savePlacement();
  }, 400);
  try {
    const doc = popup.document;
    doc.title = title;
    Object.assign(doc.body.style, { margin: "0", overflow: "hidden" });
    const root = doc.createElement("div");
    root.dataset.floatingWindow = name;
    doc.body.appendChild(root);
    stopMirror = mirrorDocument(document, doc);
    if (prepare) {
      void prepare(doc).then(() => {
        if (!disposed && !popup.closed) onReady(root);
      }, returnToOpener);
    } else {
      onReady(root);
    }
    return dispose;
  } catch {
    dispose();
    return null;
  }
}
