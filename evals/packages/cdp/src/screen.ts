import { browserScript } from "./browser-script.ts";
import { evaluate } from "./cdp.ts";
import type { Surface } from "./surface.ts";

export interface Viewport {
  width: number;
  height: number;
  deviceScaleFactor: number;
}

export async function setViewport(surface: Surface, viewport: Viewport): Promise<void> {
  await surface.client.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor,
    mobile: false,
  });
}

export async function emulateFocus(surface: Surface): Promise<void> {
  await surface.client.send("Emulation.setFocusEmulationEnabled", { enabled: true });
}

export async function paintBackdrop(surface: Surface, color: string): Promise<void> {
  await evaluate(surface.client, browserScript((color) => {
    if (!document.getElementById("docs-shots-backdrop")) {
      const style = document.createElement("style");
      style.id = "docs-shots-backdrop";
      style.textContent = `html { background-color: ${color} !important; }`;
      document.head.appendChild(style);
    }
    return true;
  }, [color]));
}

/**
 * Capture only the element matching `selector`, with `padding` CSS pixels of page around it.
 * The element must be scrolled fully into the viewport: apps that scroll an inner container
 * lose that scroll when the capture grows beyond the viewport.
 */
export async function captureElement(surface: Surface, selector: string, padding: number): Promise<Buffer> {
  const box = await evaluate(surface.client, browserScript((args) => {
    const element = document.querySelector(args.selector);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    const x = Math.max(0, rect.left - args.padding);
    const y = Math.max(0, rect.top - args.padding);
    return {
      x,
      y,
      width: Math.min(rect.right + args.padding, window.innerWidth) - x,
      height: rect.bottom + args.padding - y,
      fits: rect.bottom + args.padding <= window.innerHeight,
    };
  }, [{ selector, padding }]));
  if (!box) throw new Error(`Nothing on the page matches ${selector}.`);
  if (!box.fits) throw new Error(`${selector} does not fit in the viewport; make the shot's viewport taller.`);
  const payload = await surface.client.send("Page.captureScreenshot", {
    format: "png",
    clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 },
  });
  if (typeof payload !== "object" || payload === null || !("data" in payload) || typeof payload.data !== "string") {
    throw new Error("Page.captureScreenshot did not return base64 PNG data.");
  }
  return Buffer.from(payload.data, "base64");
}

/** Hide the Next.js dev indicator a dev server adds to every page; it is never part of the product. */
export async function hideDevOverlays(surface: Surface): Promise<void> {
  await evaluate(surface.client, () => {
    if (!document.getElementById("docs-shots-dev-overlays")) {
      const style = document.createElement("style");
      style.id = "docs-shots-dev-overlays";
      style.textContent = "nextjs-portal { display: none !important; }";
      document.head.appendChild(style);
    }
    return true;
  });
}

/** Stop CSS motion and text carets so two clean frames can be pixel-identical. */
export async function freezeMotion(surface: Surface): Promise<void> {
  await evaluate(surface.client, () => {
    if (!document.getElementById("docs-shots-freeze")) {
      const style = document.createElement("style");
      style.id = "docs-shots-freeze";
      style.textContent = "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }";
      document.head.appendChild(style);
    }
    return true;
  });
}
