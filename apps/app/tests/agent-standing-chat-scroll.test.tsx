import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import { JumpToLatestOverlay } from "../src/react-app/design-system/jump-to-latest-overlay";
import { useAgentThreadScroll } from "../src/react-app/domains/agents/agent-thread-scroll";

let ownsDom = false;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let resizeCallbacks: Array<() => void> = [];
let originalResizeObserver: typeof globalThis.ResizeObserver | undefined;

beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  originalResizeObserver = globalThis.ResizeObserver;
  class FakeResizeObserver {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      resizeCallbacks.push(() => this.callback([], this as unknown as ResizeObserver));
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
});

afterAll(async () => {
  if (originalResizeObserver) globalThis.ResizeObserver = originalResizeObserver;
  if (ownsDom) await GlobalRegistrator.unregister();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  resizeCallbacks = [];
});

function setGeometry(el: HTMLElement, { clientHeight, scrollHeight }: { clientHeight: number; scrollHeight: number }) {
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
}

function Harness() {
  const scroll = useAgentThreadScroll();
  return (
    <div className="relative h-96">
      <div
        ref={scroll.containerRef}
        data-testid="log"
        role="log"
        onScroll={scroll.onScroll}
        onWheel={scroll.onWheel}
        onTouchMove={scroll.onTouchMove}
        onPointerDown={scroll.onPointerDown}
        onKeyDown={scroll.onKeyDown}
      >
        <div ref={scroll.contentRef} data-testid="inner">
          content
        </div>
      </div>
      <JumpToLatestOverlay visible={scroll.showJumpToLatest} onJumpToLatest={scroll.jumpToLatest} />
    </div>
  );
}

describe("agent thread scroll and Jump to latest", () => {
  test("stays pinned to the bottom when content loads and grows instead of opening at the top", async () => {
    const { createRoot } = await import("react-dom/client");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => root?.render(<Harness />));
    const log = container.querySelector<HTMLDivElement>('[data-testid="log"]')!;
    setGeometry(log, { clientHeight: 500, scrollHeight: 120 });
    log.scrollTop = 0;

    // Transcript finishes loading and expands well past viewport height
    setGeometry(log, { clientHeight: 500, scrollHeight: 3200 });
    // Even if a layout scroll event fires before ResizeObserver with scrollTop=0, stay pinned
    await act(async () => {
      log.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(log.scrollTop).toBe(2700);
    expect(container.querySelector("[data-jump-to-latest]")).toBeNull();

    // Subsequent streaming growth keeps the log at the bottom
    setGeometry(log, { clientHeight: 500, scrollHeight: 3600 });
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
    });
    expect(log.scrollTop).toBe(3100);
    expect(container.querySelector("[data-jump-to-latest]")).toBeNull();
  });

  test("unpins on upward user scroll, shows Jump to latest, and jumps smoothly back to bottom", async () => {
    const { createRoot } = await import("react-dom/client");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => root?.render(<Harness />));
    const log = container.querySelector<HTMLDivElement>('[data-testid="log"]')!;
    let lastScrollTo: { top?: number; behavior?: ScrollBehavior } | null = null;
    log.scrollTo = ((options?: ScrollToOptions | number, y?: number) => {
      if (typeof options === "object" && options !== null) {
        lastScrollTo = options;
        if (typeof options.top === "number") log.scrollTop = options.top;
      } else if (typeof y === "number") {
        log.scrollTop = y;
      }
    }) as HTMLElement["scrollTo"];

    setGeometry(log, { clientHeight: 500, scrollHeight: 2500 });
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
    });
    expect(log.scrollTop).toBe(2000);
    expect(container.querySelector("[data-jump-to-latest]")).toBeNull();

    // User scrolls up to read older messages
    await act(async () => {
      log.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
      log.scrollTop = 600;
      log.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    const button = container.querySelector<HTMLButtonElement>("[data-jump-to-latest]");
    expect(button).not.toBeNull();
    expect(button?.textContent).toContain("Jump to latest");

    // New content arriving while scrolled up must NOT yank the user away from scrollTop=600
    setGeometry(log, { clientHeight: 500, scrollHeight: 2900 });
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
    });
    expect(log.scrollTop).toBe(600);
    expect(container.querySelector("[data-jump-to-latest]")).not.toBeNull();

    // Clicking Jump to latest scrolls smoothly to the bottom and hides the pill
    await act(async () => {
      button?.click();
    });
    expect(lastScrollTo).toEqual({ top: 2400, behavior: "smooth" });
    expect(log.scrollTop).toBe(2400);
    expect(container.querySelector("[data-jump-to-latest]")).toBeNull();
  });

  test("re-pins automatically when the user scrolls back down to the bottom", async () => {
    const { createRoot } = await import("react-dom/client");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => root?.render(<Harness />));
    const log = container.querySelector<HTMLDivElement>('[data-testid="log"]')!;
    setGeometry(log, { clientHeight: 500, scrollHeight: 2000 });
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
    });
    expect(log.scrollTop).toBe(1500);

    await act(async () => {
      log.scrollTop = 400;
      log.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(container.querySelector("[data-jump-to-latest]")).not.toBeNull();

    await act(async () => {
      log.scrollTop = 1490;
      log.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(container.querySelector("[data-jump-to-latest]")).toBeNull();
  });
});
