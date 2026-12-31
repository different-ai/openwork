/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, Fragment, useCallback, useRef } from "react";
import { createRoot } from "react-dom/client";
import { SESSION_SCROLL_NAVIGATION_EVENT, useSessionScrollController } from "../src/react-app/domains/session/surface/scroll-controller";
import { SessionScrollOverlay } from "../src/react-app/domains/session/surface/scroll-overlay";
import { flushSessionScrollState, getSessionScrollState, readPersistedSessionScrollState, sessionScrollKey, useSessionScrollStore } from "../src/react-app/domains/session/surface/scroll-store";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const originalResizeObserver = globalThis.ResizeObserver;
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const storageKey = "openwork:session-scroll:v1";
const frames = new Map<number, FrameRequestCallback>();
const observers: (() => void)[] = [];
const cleanups: (() => Promise<void>)[] = [];
let frameId = 0;
let now = 1_000;

beforeEach(() => {
  jest.useFakeTimers();
  spyOn(Date, "now").mockImplementation(() => now);
  spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  spyOn(window, "cancelAnimationFrame").mockImplementation((id) => { frames.delete(id); });
  Reflect.set(globalThis, "ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { observers.push(() => callback([], this)); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  useSessionScrollStore.setState({ sessions: {} });
  flushSessionScrollState();
  localStorage.clear();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  flushSessionScrollState();
  frames.clear();
  observers.length = 0;
  now = 1_000;
  Reflect.set(globalThis, "ResizeObserver", originalResizeObserver);
  mock.restore();
  jest.useRealTimers();
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function state(id = "a", owner?: string) {
  return getSessionScrollState(useSessionScrollStore.getState().sessions, id, owner);
}

test("a provider notice keeps the latest message pinned before resize delivery without moving a reader", async () => {
  const view = fixture();
  view.layout.stableMessages = true;
  await view.render();
  runFrames();
  expect(view.container.scrollTop).toBe(800);
  view.layout.providerNoticeVisible = true;
  view.layout.viewportHeight -= 42;
  await view.render();
  expect(view.container.scrollTop).toBe(842);
  view.wheel(320);
  now += 1000;
  view.layout.providerNoticeVisible = false;
  view.layout.viewportHeight += 42;
  await view.render();
  expect(view.container.scrollTop).toBe(320);
  expect(state().mode).toBe("manual");
});

test("a focused inline app holds its place through streaming and resize until Jump to latest", async () => {
  const view = fixture(undefined, {}, true);
  await view.render();
  runFrames();
  const app = document.createElement("div");
  app.setAttribute("data-mcp-app-resource", "ui://fixture/report");
  const field = app.appendChild(document.createElement("input"));
  view.container.querySelector('[data-message-id="latest"]')?.append(app);
  field.focus();
  expect(document.activeElement).toBe(field);
  const top = view.container.scrollTop;
  view.layout.height += 600;
  await view.render();
  await act(async () => { for (const notify of observers) notify(); runFrames(); });
  expect(view.container.scrollTop).toBe(top);
  expect(state().mode).toBe("manual");
  expect(view.container.textContent).toContain("Jump to latest");
  field.blur();
  await act(async () => { view.controls.jumpToLatest("auto"); runFrames(); });
  expect(view.container.scrollTop).toBe(1400);
  expect(state().mode).toBe("stickyBottom");
});

test("mobile send reserves answer space and keeps the new turn through keyboard resize and streaming", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: true });
  spyOn(window, "matchMedia").mockReturnValue(media);
  const view = fixture(undefined, {}, true);
  view.layout.messages = [{ id: "first", top: 0, height: 300 }, { id: "sent", top: 300, height: 48 }];
  view.layout.height = 348;
  await view.render("a", true, "sent");
  expect(view.container.scrollTop).toBe(300);
  expect(view.container.scrollHeight).toBe(500);
  expect(state().mode).toBe("manual");
  expect(view.container.textContent).not.toContain("Jump to latest");
  view.layout.viewportHeight = 300;
  await act(async () => {
    for (const observer of observers) observer();
    runFrames();
  });
  expect(view.container.scrollTop).toBe(300);
  expect(view.container.scrollHeight).toBe(600);
  expect(view.container.textContent).not.toContain("Jump to latest");
  view.layout.height = 450;
  await view.render("a", true, "sent");
  expect(view.container.scrollTop).toBe(300);
  expect(view.container.scrollHeight).toBe(600);
  expect(view.container.textContent).not.toContain("Jump to latest");
  view.layout.viewportHeight = 100;
  await act(async () => { for (const observer of observers) observer(); });
  expect(view.container.textContent).toContain("Jump to latest");
  view.layout.viewportHeight = 300;
  await act(async () => { for (const observer of observers) observer(); });
  expect(view.container.textContent).not.toContain("Jump to latest");
  view.layout.height = 900;
  await view.render("a", true, "sent");
  expect(view.container.scrollTop).toBe(300);
  expect(view.container.scrollHeight).toBe(900);
  expect(view.container.textContent).toContain("Jump to latest");
  await act(async () => {
    view.controls.markScrollGesture();
    view.container.scrollTop = 150;
    view.container.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  view.layout.height = 950;
  await view.render("a", true, "sent");
  expect(view.container.scrollTop).toBe(150);
  view.layout.messages.push({ id: "next", top: 950, height: 48 });
  view.layout.height = 998;
  await view.render("a", true, "next");
  expect(view.container.scrollTop).toBe(950);
  expect(view.container.scrollHeight).toBe(1250);
  expect(view.container.textContent).not.toContain("Jump to latest");
  await act(async () => {
    view.controls.jumpToLatest("auto");
    runFrames();
  });
  view.layout.height = 1400;
  await view.render("a", true, "next");
  runFrames();
  expect(view.container.scrollTop).toBe(1100);
  expect(state().mode).toBe("stickyBottom");
});

test("mobile send reserves answer space when the engine gives the sent message its own ID (OpenCode v2)", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: true });
  spyOn(window, "matchMedia").mockReturnValue(media);
  const view = fixture(undefined, {}, true);
  view.layout.messages = [{ id: "first", top: 0, height: 300, role: "user" }];
  view.layout.height = 300;
  await view.render("a", true, "client-draft-id");
  // The older turn is never mistaken for the one just sent.
  expect(view.container.scrollHeight).toBe(300);
  view.layout.messages.push({ id: "msg_server", top: 300, height: 48, role: "user" });
  view.layout.height = 348;
  await view.render("a", true, "client-draft-id");
  expect(view.container.scrollTop).toBe(300);
  expect(view.container.scrollHeight).toBe(500);
  expect(view.container.textContent).not.toContain("Jump to latest");
});

test("mobile send keeps its reserved space when the engine replaces the optimistic row with its own ID", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: true });
  spyOn(window, "matchMedia").mockReturnValue(media);
  const view = fixture(undefined, {}, true);
  view.layout.messages = [{ id: "first", top: 0, height: 300, role: "user" }, { id: "client-draft-id", top: 300, height: 48, role: "user" }];
  view.layout.height = 348;
  await view.render("a", true, "client-draft-id");
  expect(view.container.scrollTop).toBe(300);
  view.layout.messages = [{ id: "first", top: 0, height: 300, role: "user" }, { id: "msg_server", top: 300, height: 48, role: "user" }];
  await view.render("a", true, "client-draft-id");
  expect(view.container.scrollTop).toBe(300);
  expect(view.container.scrollHeight).toBe(500);
});

test("manual navigation restores jump to latest even when the short mobile turn still fits", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: true });
  spyOn(window, "matchMedia").mockReturnValue(media);
  const view = fixture(undefined, {}, true);
  view.layout.messages = [{ id: "first", top: 0, height: 300 }, { id: "sent", top: 300, height: 48 }];
  view.layout.height = 348;
  await view.render("a", true, "sent");
  expect(view.container.textContent).not.toContain("Jump to latest");
  await act(async () => {
    view.controls.markScrollGesture();
    view.container.scrollTop = 290;
    view.container.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  expect(view.container.textContent).toContain("Jump to latest");
  expect(state().mode).toBe("manual");
  expect(view.container.textContent).not.toContain("Jump to start");
  const jump = view.container.querySelector<HTMLButtonElement>("button");
  expect(jump?.classList.contains("rounded-full")).toBe(true);
  expect(jump?.querySelector(".sr-only")?.textContent).toBe("Jump to latest");
  await act(async () => { jump?.click(); runFrames(); });
  expect(state().mode).toBe("stickyBottom");
  expect(view.container.textContent).not.toContain("Jump to latest");
});

test("desktop Jump to latest shows a working indicator only while streaming", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: false });
  spyOn(window, "matchMedia").mockReturnValue(media);
  const view = fixture(undefined, {}, true);
  await view.render("a", true, null, true);
  await act(async () => {
    view.controls.markScrollGesture();
    view.container.scrollTop = 200;
    view.container.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  expect(view.container.textContent).toContain("Jump to latest");
  expect(view.container.querySelector("button .ow-dot-matrix-dot")).not.toBeNull();
  await view.render("a", true, null, false);
  expect(view.container.textContent).toContain("Jump to latest");
  expect(view.container.querySelector("button .ow-dot-matrix-dot")).toBeNull();
});

test("desktop short sends still clamp to the bottom without reserved answer space", async () => {
  const media = window.matchMedia("(max-width: 1023px)");
  Object.defineProperty(media, "matches", { value: false });
  spyOn(window, "matchMedia").mockReturnValue(media);
  const view = fixture(undefined, {}, true);
  view.layout.messages = [{ id: "first", top: 0, height: 300 }, { id: "sent", top: 300, height: 48 }];
  view.layout.height = 348;
  await view.render("a", true, "sent");
  expect(view.container.scrollTop).toBe(148);
  expect(view.container.scrollHeight).toBe(348);
  expect(state().mode).toBe("stickyBottom");
  expect(view.container.textContent).not.toContain("Jump to latest");
  await act(async () => {
    view.controls.markScrollGesture();
    view.container.scrollTop = 100;
    view.container.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  expect(view.container.textContent).toContain("Jump to latest");
});

function runFrames() {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(now);
}

function observeStorageWrites() {
  const storage = window.localStorage;
  const setItem = storage.setItem;
  const writes = mock(setItem);
  // Happy DOM caches bound methods; defineProperty bypasses that binding while
  // the forwarding mock still exercises real storage and serialized values.
  Object.defineProperty(storage, "setItem", { configurable: true, writable: true, value: writes });
  cleanups.push(async () => {
    Object.defineProperty(storage, "setItem", { configurable: true, writable: true, value: setItem });
  });
  return writes;
}

function fixture(geometryOwner?: string, pagination: Pick<Parameters<typeof useSessionScrollController>[0], "historyPages" | "windowReady" | "pageForAnchor" | "historyComplete" | "ensureFullHistory" | "submittedMessageId"> = {}, renderOverlay = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const layout = {
    height: 1_000,
    roundScroll: false,
    providerNoticeVisible: false,
    stableMessages: false,
    viewportHeight: 200,
    viewportWidth: 500,
    complete: true,
    virtualized: false,
    transcriptHidden: false,
    transcriptCommitted: true,
    fallback: false,
    placeholders: [] as { id: string; before: string; top: number; height: number }[],
    messages: [
      { id: "first", top: 0, height: 300 },
      { id: "reading", top: 300, height: 300 },
      { id: "latest", top: 600, height: 400 },
    ] as { id: string; top: number; height: number; role?: string }[],
  };
  let scrollTop = 0;
  const scrollWrites: number[] = [];
  let controls: ReturnType<typeof useSessionScrollController> | undefined;
  let unmounted = false;
  function Harness({ sessionId, ready, submittedMessageId, streaming }: { sessionId: string; ready: boolean; submittedMessageId: string | null; streaming: boolean }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const setContainer = useCallback((node: HTMLDivElement | null) => {
      containerRef.current = node;
      if (!node) return;
      Object.defineProperties(node, {
        scrollHeight: { configurable: true, get: () => layout.height + Number.parseFloat(contentRef.current?.style.paddingBottom || "0") },
        clientHeight: { configurable: true, get: () => layout.viewportHeight },
        clientWidth: { configurable: true, get: () => layout.viewportWidth },
        scrollTop: { configurable: true, get: () => scrollTop, set: (top: number) => {
          scrollWrites.push(top);
          scrollTop = Math.max(0, Math.min(layout.roundScroll ? Math.round(top) : top, node.scrollHeight - layout.viewportHeight));
        } },
        scrollTo: { configurable: true, value: (options: ScrollToOptions) => { node.scrollTop = options.top ?? scrollTop; } },
        getBoundingClientRect: { configurable: true, value: () => new DOMRect(0, 40, layout.viewportWidth, layout.viewportHeight) },
      });
    }, []);
    const scroll = useSessionScrollController({
      selectedSessionId: sessionId, geometryOwner, submittedMessageId, historyReady: ready,
      renderedMessages: layout.stableMessages ? layout.messages : [...layout.messages],
      providerNoticeVisible: layout.providerNoticeVisible, containerRef, contentRef, ...pagination,
    });
    controls = scroll;
    return <div ref={setContainer} onScroll={scroll.handleScroll} onWheel={(event) => scroll.markScrollGesture(event.target)}
      onPointerDown={(event) => { if (event.target === event.currentTarget) scroll.markScrollGesture(event.target); }}>
      <div ref={(node) => {
        contentRef.current = node;
        if (node) node.getBoundingClientRect = () => new DOMRect(0, 40 - scrollTop, 500, layout.height + Number.parseFloat(node.style.paddingBottom || "0"));
      }} data-thread-virtualized={layout.virtualized}>
        {!ready || layout.fallback ? <div data-thread-loading /> : null}
        {layout.transcriptCommitted ? <div data-thread-history-complete={layout.complete} ref={(node) => {
          if (node) node.getBoundingClientRect = () => layout.transcriptHidden ? new DOMRect() : new DOMRect(0, 40 - scrollTop, 500, layout.height);
        }}>
        {layout.messages.map((message) => <Fragment key={message.id}>
          {layout.placeholders.filter((placeholder) => placeholder.before === message.id).map((placeholder) =>
            <div key={placeholder.id} data-thread-placeholder={placeholder.id} ref={(node) => {
              if (node) node.getBoundingClientRect = () => new DOMRect(0, 40 + placeholder.top - scrollTop, 500, placeholder.height);
            }} />)}
          <div data-thread-group={layout.virtualized ? message.id : undefined}>
            <div data-message-id={message.id} data-message-role={message.role} ref={(node) => {
              if (node) node.getBoundingClientRect = () => layout.transcriptHidden ? new DOMRect() : new DOMRect(0, 40 + message.top - scrollTop, 500, message.height);
            }}>{message.id}</div>
          </div>
        </Fragment>)}
        </div> : null}
        <div data-scrollable>Nested scroll area</div>
      </div>
      {renderOverlay ? <SessionScrollOverlay sessionId={sessionId} owner={geometryOwner} isStreaming={streaming}
        mobileTurnFullyVisible={scroll.mobileTurnFullyVisible}
        onJumpToLatest={scroll.jumpToLatest} onJumpToStartOfMessage={scroll.jumpToStartOfMessage} /> : null}
    </div>;
  }
  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await act(async () => root.unmount());
    host.remove();
  };
  cleanups.push(unmount);
  return {
    layout,
    scrollWrites,
    unmount,
    async render(sessionId = "a", ready = true, submittedMessageId: string | null = null, streaming = false) { await act(async () => root.render(<Harness sessionId={sessionId} ready={ready} submittedMessageId={submittedMessageId} streaming={streaming} />)); },
    get container() {
      const container = host.firstElementChild;
      if (!(container instanceof HTMLDivElement)) throw new Error("Missing scroll viewport");
      return container;
    },
    get controls() {
      if (!controls) throw new Error("Missing scroll controller");
      return controls;
    },
    scroll(top: number) {
      this.container.scrollTop = top;
      this.container.dispatchEvent(new Event("scroll"));
    },
    wheel(top: number) {
      this.container.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: top - scrollTop }));
      this.scroll(top);
    },
    resize() { for (const callback of observers) callback(); },
  };
}

describe("session reading position", () => {
  test("returning to a split chat does not consume its anchor at the previous chat's full width", async () => {
    const view = fixture("owner", { windowReady: true });
    await view.render();
    view.wheel(550);
    await view.render("b");
    const messages = view.layout.messages;
    view.layout.viewportWidth = 1800;
    view.layout.height = 420;
    view.layout.messages = [
      { id: "first", top: 0, height: 100 },
      { id: "reading", top: 100, height: 100 },
      { id: "latest", top: 200, height: 220 },
    ];
    await view.render("a");
    view.layout.viewportWidth = 500;
    view.layout.height = 1000;
    view.layout.messages = messages;
    await view.render("a");
    view.resize();
    expect(view.container.scrollTop).toBe(550);
    expect(state("a", "owner").anchor).toEqual({ messageId: "reading", offset: -250 });
  });

  test("a genuinely resized chat restores on its first layout unless the reader scrolled first", async () => {
    const view = fixture("owner");
    await view.render();
    view.wheel(350);
    await view.render("b");
    view.layout.viewportWidth = 650;
    await view.render("a");
    view.resize();
    expect(view.container.scrollTop).toBe(350);
    await view.render("b");
    view.layout.viewportWidth = 800;
    await view.render("a");
    view.wheel(480);
    view.resize();
    expect(view.container.scrollTop).toBe(480);
    expect(state("a", "owner").anchor).toEqual({ messageId: "reading", offset: -180 });
  });

  test("fractional layout changes cannot accumulate scroll rounding across 50 revisits", async () => {
    const view = fixture(undefined, { windowReady: true });
    view.layout.roundScroll = true;
    await view.render();
    view.wheel(336);
    let peakDrift = 0;
    for (let visit = 0; visit < 50; visit++) {
      await view.render("b");
      view.layout.messages[1].top -= 0.125;
      await view.render("a");
      view.resize();
      runFrames();
      const offset = view.layout.messages[1].top - view.container.scrollTop;
      peakDrift = Math.max(peakDrift, Math.abs(offset + 36));
    }
    expect(peakDrift).toBeLessThanOrEqual(0.5);
    expect(state()).toMatchObject({ mode: "manual", anchor: { messageId: "reading", offset: -36 } });
  });

  test("a saved page excludes its own virtual spacers and preserves the intended fractional anchor after native scrolling", async () => {
    const page = { before: "older", limit: 24, lineage: [null, "older"] };
    const historyPages = { firstPageBefore: "older", lastPageBefore: "older", leadingHeight: 800, trailingHeight: 1200,
      version: {}, hasOlder: true, hasNewer: true, loading: false, failed: false, load: async () => {} };
    const view = fixture("owner", { historyPages, windowReady: true, pageForAnchor: () => page });
    const key = sessionScrollKey("a", "owner");
    useSessionScrollStore.getState().setManualScroll(key, 1536, null, { messageId: "reading", offset: -36 });
    view.layout.complete = false;
    view.layout.virtualized = true;
    view.layout.height = 4000;
    view.layout.messages = [{ id: "reading", top: 1500, height: 400 }];
    view.layout.placeholders = [
      { id: "history-prefix", before: "reading", top: 0, height: 800 },
      { id: "placeholder:hidden", before: "reading", top: 800, height: 700 },
    ];
    await view.render();
    view.layout.messages[0].top += 99.875;
    view.scroll(1636);
    expect(state("a", "owner")).toMatchObject({ scrollTop: 1636, anchor: { messageId: "reading", offset: -36 },
      geometry: { before: 800, after: 1200, page } });
  });

  test.each(["b", "bc"])("a previous visit cannot move the current one after switching through %s", async (away) => {
    const view = fixture();
    await view.render();
    const previous = view.controls;
    view.wheel(336);
    for (const id of away) await view.render(id);
    await view.render("a");
    expect(view.container.scrollTop).toBe(336);
    view.scrollWrites.length = 0;
    const navigation = mock(() => {});
    view.container.addEventListener(SESSION_SCROLL_NAVIGATION_EVENT, navigation);
    previous.jumpToLatest("auto");
    previous.refresh();
    runFrames();
    expect(view.scrollWrites).toEqual([]);
    expect(navigation).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ mode: "manual", anchor: { messageId: "reading", offset: -36 } });
    view.controls.jumpToLatest("auto");
    runFrames();
    expect(view.container.scrollTop).toBe(800);
  });

  test("preserves the restored row across late resizes above it without double-counting a native adjustment", async () => {
    const view = fixture();
    await view.render();
    view.wheel(336);
    await view.render("b");
    await view.render("a");
    const grow = (delta: number) => {
      view.layout.messages[0].height += delta;
      view.layout.messages[1].top += delta;
      view.layout.messages[2].top += delta;
      view.layout.height += delta;
    };
    view.scrollWrites.length = 0;
    grow(240);
    view.resize();
    runFrames();
    expect(view.scrollWrites).toEqual([576]);
    expect(view.container.scrollTop).toBe(576);
    grow(120);
    view.container.scrollTop += 120;
    view.scrollWrites.length = 0;
    view.resize();
    view.container.dispatchEvent(new Event("scroll"));
    runFrames();
    expect(view.scrollWrites).toEqual([]);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 696, anchor: { messageId: "reading", offset: -36 } });
    view.wheel(180);
    grow(160);
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(180);
  });

  test("dragging a divider keeps the reading offset through repeated image and text reflow", async () => {
    const view = fixture();
    view.layout.virtualized = true;
    await view.render();
    view.wheel(336);
    now += 1_000;
    for (let frame = 0; frame <= 60; frame++) {
      const delta = Math.min(frame, 60 - frame) * 12;
      view.layout.viewportWidth = 900 - delta;
      view.layout.messages[0].height = 300 + delta;
      view.layout.messages[1].top = 300 + delta;
      view.layout.messages[2].top = 600 + delta;
      view.layout.height = 1000 + delta;
      view.resize();
      runFrames();
      expect(view.layout.messages[1].top - view.container.scrollTop).toBe(-36);
    }
    expect(state().anchor).toEqual({ messageId: "reading", offset: -36 });
  });

  test("a resize cannot apply another pane's newer position for the same session", async () => {
    const first = fixture();
    const second = fixture();
    await first.render();
    first.wheel(336);
    await second.render();
    first.wheel(125);
    now += 1_000;
    second.scrollWrites.length = 0;
    second.resize();
    expect(second.scrollWrites).toEqual([]);
    expect(second.container.scrollTop).toBe(336);
  });

  test("a short preview clamped during wheel momentum cannot turn manual reading into live following", async () => {
    const view = fixture();
    await view.render();
    view.wheel(336);
    const messages = view.layout.messages;
    view.layout.complete = false;
    view.layout.messages = [{ id: "latest", top: 0, height: 100 }];
    view.layout.height = view.layout.viewportHeight;
    await view.render();
    view.scroll(0);
    expect(state()).toMatchObject({ mode: "manual", anchor: { messageId: "reading", offset: -36 } });
    now += 1_000;
    view.layout.complete = true;
    view.layout.messages = messages;
    view.layout.height = 1_000;
    view.scrollWrites.length = 0;
    await view.render();
    view.resize();
    runFrames();
    expect(view.scrollWrites).toEqual([336]);
    expect(view.container.scrollTop).toBe(336);
  });

  test("start-of-message supersedes pending top navigation even when its history completes late", async () => {
    let finish = () => {};
    const cancelRestore = mock(() => {});
    const options = { historyComplete: false, ensureFullHistory: () => new Promise<void>((resolve) => { finish = resolve; }),
      historyPages: { version: {}, hasOlder: false, hasNewer: false, loading: false, failed: false, load: async () => {}, cancelRestore } };
    const view = fixture("owner-a", options);
    await view.render();
    const navigation = view.controls.scrollToTop();
    view.controls.jumpToStartOfMessage("auto");
    expect(view.container.scrollTop).toBe(600);
    options.historyComplete = true;
    await act(async () => finish());
    await view.render();
    expect(view.container.scrollTop).toBe(600);
    expect(await navigation).toBe(false);
    expect(cancelRestore).toHaveBeenCalledTimes(2);
  });

  test("start-of-message clears the old page anchor without aborting user paging", async () => {
    let finish = () => {};
    const load = mock(() => new Promise<void>((resolve) => { finish = resolve; }));
    const cancelRestore = mock(() => {});
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load, cancelRestore };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    await view.render();
    view.wheel(100);
    expect(load.mock.calls).toEqual([["older"]]);
    view.controls.jumpToStartOfMessage("auto");
    expect(view.container.scrollTop).toBe(600);
    for (const message of view.layout.messages) message.top += 400;
    view.layout.height += 400;
    pages.version = {};
    await act(async () => finish());
    await view.render();
    expect(view.container.scrollTop).toBe(600);
    expect(state("a", "owner-a").anchor?.messageId).toBe("latest");
    expect(cancelRestore).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test.each(["resolve", "reject"])("an abandoned top request cannot %s a newer top navigation", async (outcome) => {
    const reads: { resolve: () => void; reject: (error: Error) => void }[] = [];
    const options = { historyComplete: true, ensureFullHistory: () => new Promise<void>((resolve, reject) => { reads.push({ resolve, reject }); }) };
    const view = fixture("owner-a", options);
    await view.render();
    const first = view.controls.scrollToTop().catch(() => false);
    view.controls.jumpToLatest("auto");
    const second = view.controls.scrollToTop();
    await act(async () => outcome === "resolve" ? reads[0].resolve() : reads[0].reject(new Error("Abandoned read")));
    expect(await first).toBe(false);
    expect(view.container.scrollTop).toBe(800);
    await act(async () => reads[1].resolve());
    expect(await second).toBe(true);
    expect(view.container.scrollTop).toBe(0);
  });

  test("submission cancels old top and page anchors once without reviving them on later renders", async () => {
    let finish = () => {};
    const cancelRestore = mock(() => {});
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false,
      load: async () => {}, cancelRestore };
    const options = { historyPages: pages, windowReady: true, historyComplete: false, submittedMessageId: "",
      ensureFullHistory: () => new Promise<void>((resolve) => { finish = resolve; }) };
    const view = fixture("owner-a", options);
    await view.render();
    view.wheel(100);
    const navigation = view.controls.scrollToTop();
    options.submittedMessageId = "latest";
    await view.render();
    expect(view.container.scrollTop).toBe(600);
    options.historyComplete = true;
    pages.version = {};
    await act(async () => finish());
    await view.render();
    expect(await navigation).toBe(false);
    expect(view.container.scrollTop).toBe(600);
    expect(cancelRestore).toHaveBeenCalledTimes(3);
  });

  test.each(["viewport", "message"])("a %s pointer press cancels page recovery only after actual scrolling", async (target) => {
    const cancelRestore = mock(() => {});
    const pages = { version: {}, hasOlder: false, hasNewer: false, loading: true, failed: false, load: async () => {}, cancelRestore };
    const view = fixture("owner-a", { historyPages: pages });
    await view.render("a", false);
    const element = target === "viewport" ? view.container : view.container.querySelector("[data-message-id]");
    if (!element) throw new Error("Missing pointer target");
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    expect(cancelRestore).not.toHaveBeenCalled();
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    expect(cancelRestore).not.toHaveBeenCalled();
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 2 }));
    view.scroll(80);
    expect(cancelRestore).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 2 }));
    await view.render();
    expect(view.container.scrollTop).toBe(80);
  });

  test("a wheel gesture without movement keeps the anchor of legitimate pending user paging", async () => {
    let finish = () => {};
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false,
      load: () => new Promise<void>((resolve) => { finish = resolve; }) };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    await view.render();
    view.wheel(100);
    view.wheel(100);
    for (const message of view.layout.messages) message.top += 400;
    view.layout.height += 400;
    pages.version = {};
    await act(async () => finish());
    await view.render();
    expect(view.container.scrollTop).toBe(500);
    expect(state("a", "owner-a").anchor).toEqual({ messageId: "first", offset: -100 });
  });

  test("background sticky reconciliation does not cancel history restoration", async () => {
    const cancelRestore = mock(() => {});
    const pages = { version: {}, hasOlder: false, hasNewer: false, loading: false, failed: false, load: async () => {}, cancelRestore };
    const view = fixture("owner-a", { historyPages: pages });
    await view.render();
    runFrames();
    view.layout.height += 100;
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(900);
    expect(cancelRestore).not.toHaveBeenCalled();
    view.controls.scrollToBottom();
    expect(cancelRestore).toHaveBeenCalledTimes(1);
  });

  test.each(["keyboard", "wheel", "pointer"])("a padded page prepend preserves its boundary anchor until the next %s gesture", async (gesture) => {
    let finish = () => {};
    const load = mock(() => new Promise<void>((resolve) => { finish = resolve; }));
    const newest = { before: null, limit: 24, lineage: [null] };
    const older = { before: "older-page", limit: 24, lineage: [null, "older-page"] };
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true,
      pageForAnchor: (id) => id === "126" ? older : newest });
    view.layout.virtualized = true;
    view.layout.complete = false;
    view.layout.viewportHeight = 612;
    view.layout.height = 2232;
    view.layout.messages = [{ id: "127", top: 16, height: 84 }, { id: "150", top: 2132, height: 84 }];
    await view.render();
    view.container.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    view.scroll(0);
    expect(load.mock.calls).toEqual([["older"]]);
    expect(state("a", "owner-a")).toMatchObject({ anchor: { messageId: "127", offset: 16 }, geometry: { page: newest } });
    view.layout.messages = [{ id: "126", top: 16 + 2208 - 92, height: 84 },
      { id: "127", top: 16 + 2208, height: 84 }, { id: "150", top: 2132 + 2208, height: 84 }];
    view.layout.height += 2208;
    pages.version = {};
    await view.render();
    await act(async () => finish());
    expect(view.container.scrollTop).toBe(2208);
    expect(state("a", "owner-a")).toMatchObject({ anchor: { messageId: "127", offset: 16 }, geometry: { page: newest } });
    for (const message of view.layout.messages) message.top += 120;
    view.layout.height += 120;
    view.container.scrollTop += 120;
    view.resize();
    view.scroll(view.container.scrollTop);
    expect(state("a", "owner-a")).toMatchObject({ scrollTop: 2328, anchor: { messageId: "127", offset: 16 }, geometry: { page: newest } });
    pages.hasOlder = false;
    if (gesture === "keyboard") view.container.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
    if (gesture === "pointer") view.container.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, isPrimary: true, button: 0, bubbles: true }));
    if (gesture === "wheel") view.wheel(view.container.scrollTop - 92);
    else view.scroll(view.container.scrollTop - 92);
    if (gesture === "pointer") window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, isPrimary: true, button: 0 }));
    expect(state("a", "owner-a")).toMatchObject({ anchor: { messageId: "126", offset: 16 }, geometry: { page: older } });
  });

  test("virtual geometry saves only the contiguous reading window, excluding the pinned tail", async () => {
    const view = fixture("owner-a");
    view.layout.virtualized = true;
    view.layout.height = 4000;
    view.layout.messages[2].top = 3600;
    view.layout.placeholders = [{ id: "placeholder:gap", before: "latest", top: 600, height: 3000 }];
    await view.render();
    view.wheel(325);
    expect(state("a", "owner-a")).toMatchObject({ anchor: { messageId: "reading", offset: -25 },
      geometry: { before: 0, after: 3400, messageIds: ["first", "reading"] } });
    const geometry = state("a", "owner-a").geometry;
    view.wheel(1200);
    expect(state("a", "owner-a").geometry).toEqual(geometry);
    view.layout.messages = [{ id: "destination", top: 1200, height: 300 }, view.layout.messages[2]];
    view.layout.placeholders = [
      { id: "placeholder:before", before: "destination", top: 0, height: 1200 },
      { id: "placeholder:after", before: "latest", top: 1500, height: 2100 },
    ];
    await view.render();
    expect(state("a", "owner-a")).toMatchObject({ scrollTop: 1200, anchor: { messageId: "destination", offset: 0 },
      geometry: { before: 1200, after: 2500, messageIds: ["destination"] } });
  });

  test("virtual gaps do not trigger older-page requests until the loaded boundary is reached", async () => {
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.virtualized = true;
    view.layout.complete = false;
    view.layout.placeholders = [{ id: "placeholder:loaded", before: "first", top: 0, height: 1000 }];
    for (const message of view.layout.messages) message.top += 1000;
    view.layout.height += 1000;
    await view.render();
    view.wheel(1100);
    runFrames();
    expect(load).not.toHaveBeenCalled();
    view.layout.placeholders[0].id = "history-prefix";
    await view.render();
    expect(load.mock.calls).toEqual([["older"]]);
  });

  test("after the reader scrolls, older pages keep loading until three screens are ready above", async () => {
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.complete = false;
    await view.render();
    // Opening a conversation costs no extra reads.
    expect(load).not.toHaveBeenCalled();
    view.wheel(500);
    expect(load).toHaveBeenCalledTimes(1);
    const grow = async (height: number) => {
      for (const message of view.layout.messages) message.top += height;
      view.layout.messages.unshift({ id: `older-${height}`, top: 0, height });
      view.layout.height += height;
      pages.version = {};
      await act(async () => { await Promise.resolve(); });
      await view.render();
      runFrames();
    };
    pages.version = {};
    await view.render();
    expect(load).toHaveBeenCalledTimes(2);
    await grow(4000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])("older paging reaches the loaded boundary while its first groups are virtualized (reserved prefix: %s)", async (reserved) => {
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.virtualized = true;
    view.layout.complete = false;
    view.layout.height = 5000;
    view.layout.messages = [{ id: "latest", top: 4600, height: 400 }];
    view.layout.placeholders = [
      ...(reserved ? [{ id: "history-prefix", before: "latest", top: 0, height: 1000 }] : []),
      { id: "placeholder:loaded", before: "latest", top: reserved ? 1000 : 0, height: reserved ? 3600 : 4600 },
    ];
    await view.render();
    view.wheel(2000);
    runFrames();
    expect(load).not.toHaveBeenCalled();
    view.wheel(0);
    runFrames();
    if (!reserved) {
      expect(load).not.toHaveBeenCalled();
      view.layout.messages.unshift({ id: "first", top: 0, height: 300 });
      view.layout.placeholders[0] = { id: "placeholder:loaded", before: "latest", top: 300, height: 4300 };
      await view.render();
    }
    expect(load.mock.calls).toEqual([["older"]]);
    if (!reserved) {
      view.layout.messages.unshift({ id: "older", top: 0, height: 300 });
      for (const message of view.layout.messages.slice(1)) message.top += 300;
      view.layout.placeholders[0].top += 300;
      view.layout.height += 300;
      pages.version = {};
      await view.render();
      expect(state("a", "owner-a")).toMatchObject({ scrollTop: 300, anchor: { messageId: "first", offset: 0 } });
      expect(load).toHaveBeenCalledTimes(2);
    }
  });

  test("top navigation completes only after the virtual destination mounts and saves its anchor", async () => {
    const view = fixture("owner-a", { historyComplete: true });
    view.layout.virtualized = true;
    view.layout.height = 5000;
    view.layout.messages = [{ id: "latest", top: 4600, height: 400 }];
    view.layout.placeholders = [{ id: "placeholder:first", before: "latest", top: 0, height: 4600 }];
    await view.render();
    let completed = false;
    let navigation: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      navigation = view.controls.scrollToTop();
      void navigation.then(() => { completed = true; });
    });
    expect(view.container.scrollTop).toBe(0);
    expect(completed).toBe(false);
    view.layout.messages.unshift({ id: "first", top: 0, height: 300 });
    view.layout.placeholders[0] = { id: "placeholder:middle", before: "latest", top: 300, height: 4300 };
    await view.render();
    expect(await navigation).toBe(true);
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", scrollTop: 0, anchor: { messageId: "first", offset: 0 } });
  });

  test("explicit first-message navigation waits for complete history and the corresponding DOM commit", async () => {
    let finish = () => {};
    const full = mock(() => new Promise<void>((resolve) => { finish = resolve; }));
    const older = mock(async () => {});
    const options = { historyComplete: false, windowReady: true, ensureFullHistory: full,
      historyPages: { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load: older } };
    const view = fixture("owner-a", options);
    view.layout.complete = false;
    await view.render();
    const before = view.container.scrollTop;
    let navigation: Promise<boolean> = Promise.resolve(false);
    await act(async () => { navigation = view.controls.scrollToTop(); });
    expect(full).toHaveBeenCalledTimes(1);
    expect(older).not.toHaveBeenCalled();
    expect(view.container.scrollTop).toBe(before);
    await act(async () => finish());
    expect(view.container.scrollTop).toBe(before);
    for (const message of view.layout.messages) message.top += 500;
    view.layout.messages.unshift({ id: "actual-first", top: 0, height: 500 });
    view.layout.height += 500;
    view.layout.complete = true;
    options.historyComplete = true;
    await view.render();
    expect(await navigation).toBe(true);
    expect(view.container.scrollTop).toBe(0);
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", anchor: { messageId: "actual-first", offset: 0 } });
    expect(older).not.toHaveBeenCalled();
  });

  test("leaving a surface cancels a delayed first-message navigation", async () => {
    let finish = () => {};
    const options = { historyComplete: false, ensureFullHistory: () => new Promise<void>((resolve) => { finish = resolve; }) };
    const view = fixture("owner-a", options);
    await view.render();
    const navigation = view.controls.scrollToTop();
    await view.render("b");
    const destination = view.container.scrollTop;
    await act(async () => finish());
    expect(await navigation).toBe(false);
    expect(view.container.scrollTop).toBe(destination);
  });

  test("a missing saved anchor cannot be consumed while its bounded recovery is pending", async () => {
    const store = useSessionScrollStore.getState();
    const key = sessionScrollKey("a", "owner-a");
    store.setManualScroll(key, 325, null, { messageId: "saved", offset: -25 });
    const options = { windowReady: false };
    const view = fixture("owner-a", options);
    view.layout.complete = false;
    await view.render();
    expect(state("a", "owner-a")).toMatchObject({ scrollTop: 325, anchor: { messageId: "saved", offset: -25 } });
    for (const message of view.layout.messages) message.top += 400;
    view.layout.messages.unshift({ id: "saved", top: 0, height: 400 });
    view.layout.height += 400;
    options.windowReady = true;
    await view.render();
    expect(view.container.scrollTop).toBe(25);
    expect(state("a", "owner-a")).toMatchObject({ anchor: { messageId: "saved", offset: -25 } });
  });

  test("native page demand ignores sticky auto-scroll and preserves the latest message offset when older rows prepend", async () => {
    let finish = () => {};
    const load = mock(() => new Promise<void>((resolve) => { finish = resolve; }));
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load };
    const page = { before: null, limit: 24, lineage: [null] };
    const view = fixture("owner-a", { windowReady: true, historyPages: pages, pageForAnchor: () => page });
    view.layout.complete = false;
    await view.render();
    view.scroll(800);
    runFrames();
    view.resize();
    expect(load).not.toHaveBeenCalled();
    view.wheel(120);
    expect(load.mock.calls).toEqual([["older"]]);
    view.wheel(160);
    const before = state("a", "owner-a");
    expect(before).toMatchObject({ mode: "manual", anchor: { messageId: "first", offset: -160 }, geometry: { page } });
    for (const message of view.layout.messages) message.top += 400;
    view.layout.messages.unshift({ id: "older", top: 0, height: 400 });
    view.layout.height += 400;
    pages.version = {};
    pages.hasOlder = false;
    await view.render();
    finish();
    expect(view.container.scrollTop).toBe(560);
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", anchor: { messageId: "first", offset: -160 } });
    expect(load).toHaveBeenCalledTimes(1);
    flushSessionScrollState();
    expect(readPersistedSessionScrollState()[sessionScrollKey("a", "owner-a")].geometry?.page).toEqual(page);
  });

  test.each(["older", "newer"])("a passive browser scroll into a reserved %s gap demands history without claiming navigation", async (direction) => {
    const load = mock(async () => {});
    const cancelRestore = mock(() => {});
    const pages = { version: {}, hasOlder: direction === "older", hasNewer: direction === "newer", loading: false, failed: false, load, cancelRestore };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.complete = false;
    view.layout.height = 3000;
    if (direction === "older") for (const message of view.layout.messages) message.top += 2000;
    view.layout.placeholders = [{ id: direction === "older" ? "history-prefix" : "history-suffix", before: "first",
      top: direction === "older" ? 0 : 1000, height: 2000 }];
    useSessionScrollStore.getState().setManualScroll(sessionScrollKey("a", "owner-a"), direction === "older" ? 2325 : 325,
      null, { messageId: "reading", offset: -25 });
    await view.render();
    expect(load).not.toHaveBeenCalled();
    const navigation = mock(() => {});
    view.container.addEventListener(SESSION_SCROLL_NAVIGATION_EVENT, navigation);
    // Chromium can scroll the last clicked viewport for a BODY-targeted End/Home
    // key. No keydown reaches this container and there is no recent wheel gesture.
    view.scroll(direction === "older" ? 100 : 2600);
    expect(load.mock.calls).toEqual([[direction]]);
    expect(state("a", "owner-a").mode).toBe("manual");
    expect(navigation).not.toHaveBeenCalled();
    expect(cancelRestore).not.toHaveBeenCalled();
    await act(async () => { await Promise.resolve(); runFrames(); view.resize(); runFrames(); });
    // A loader that resolves without advancing must not start a retry loop.
    expect(load).toHaveBeenCalledTimes(1);
  });

  test.each([true, false])("a visible history gap keeps paging after delayed settlement (DOM commits first: %s)", async (commitFirst) => {
    let finish = () => {};
    const load = mock(() => new Promise<void>(resolve => { finish = resolve; }));
    const pages = { version: {}, hasOlder: false, hasNewer: true, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.complete = false;
    view.layout.height = 3000;
    view.layout.placeholders = [{ id: "history-suffix", before: "first", top: 1000, height: 2000 }];
    useSessionScrollStore.getState().setManualScroll(sessionScrollKey("a", "owner-a"), 325, null, { messageId: "reading", offset: -25 });
    await view.render();
    view.scroll(2600);
    expect(load.mock.calls).toEqual([["newer"]]);
    pages.loading = true;
    await view.render();
    now += 1000;
    const commitPage = async () => {
      pages.version = {};
      view.layout.messages.push({ id: "bridge", top: 1000, height: 1000 });
      view.layout.placeholders[0] = { id: "history-suffix", before: "first", top: 2000, height: 1000 };
      await view.render();
    };
    if (commitFirst) await commitPage();
    await act(async () => { finish(); await Promise.resolve(); runFrames(); });
    expect(load).toHaveBeenCalledTimes(1);
    if (!commitFirst) await commitPage();
    pages.loading = false;
    await view.render();
    runFrames();
    expect(load.mock.calls).toEqual([["newer"], ["newer"]]);
    pages.hasNewer = false;
    pages.version = {};
    view.layout.placeholders = [];
    view.layout.messages.push({ id: "covered", top: 2000, height: 1000 });
    await view.render();
    await act(async () => { finish(); await Promise.resolve(); runFrames(); view.resize(); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(view.container.scrollTop).toBe(2600);
  });

  test("passive history-gap recovery waits for readable geometry and does not retry failed pages", async () => {
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: false, hasNewer: true, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.complete = false;
    view.layout.height = 3000;
    view.layout.placeholders = [{ id: "history-suffix", before: "first", top: 1000, height: 2000 }];
    useSessionScrollStore.getState().setManualScroll(sessionScrollKey("a", "owner-a"), 325, null, { messageId: "reading", offset: -25 });
    await view.render();
    view.resize();
    expect(load).not.toHaveBeenCalled();
    view.layout.transcriptHidden = true;
    view.scroll(2600);
    expect(load).not.toHaveBeenCalled();
    view.layout.transcriptHidden = false;
    pages.failed = true;
    view.resize();
    view.scroll(2500);
    expect(load).not.toHaveBeenCalled();
  });

  test("a saved middle window demands newer data near its loaded end rather than making its suffix sticky", async () => {
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: false, hasNewer: true, loading: false, failed: false, load };
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    useSessionScrollStore.getState().setManualScroll(sessionScrollKey("a", "owner-a"), 325, null, { messageId: "reading", offset: -25 });
    view.layout.complete = false;
    view.layout.height = 2000;
    await view.render();
    expect(load).not.toHaveBeenCalled();
    view.wheel(800);
    expect(load.mock.calls).toEqual([["newer"]]);
    view.wheel(1800);
    expect(state("a", "owner-a").mode).toBe("manual");
    await Promise.resolve();
    pages.failed = true;
    view.wheel(1750);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("a stable page with a deleted saved anchor settles locally and an empty page can demand newer history", async () => {
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: false, hasNewer: true, loading: false, failed: false, load };
    const key = sessionScrollKey("a", "owner-a");
    useSessionScrollStore.getState().setManualScroll(key, 300, null, { messageId: "deleted", offset: 0 });
    const view = fixture("owner-a", { historyPages: pages, windowReady: true });
    view.layout.complete = false;
    await view.render();
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", anchor: { messageId: "reading", offset: 0 } });
    view.layout.messages = [];
    view.layout.height = 400;
    await view.render();
    view.controls.markScrollGesture(view.container);
    runFrames();
    expect(load.mock.calls).toEqual([["newer"]]);
  });

  test("persisted pagination requires a bounded nonrepeating lineage rooted at newest", () => {
    const geometry = { owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["reading"] };
    for (const lineage of [["cursor"], [null, "cursor", "cursor"], [null, ...Array.from({ length: 64 }, (_, index) => `c${index}`)]]) {
      localStorage.setItem(storageKey, JSON.stringify({ a: { mode: "manual", scrollTop: 300, anchor: { messageId: "reading", offset: 0 },
        geometry: { ...geometry, page: { before: "cursor", limit: 24, lineage } } } }));
      expect(readPersistedSessionScrollState().a.geometry?.page).toBeUndefined();
      expect(readPersistedSessionScrollState().a.geometry?.messageIds).toEqual(["reading"]);
    }
  });

  test("signals explicit navigation for pending Find cancellation, not passive sticky reconciliation", async () => {
    const view = fixture();
    await view.render();
    const navigation = mock(() => {});
    view.container.addEventListener(SESSION_SCROLL_NAVIGATION_EVENT, navigation);
    view.layout.height += 100;
    view.resize();
    runFrames();
    expect(navigation).not.toHaveBeenCalled();
    view.controls.markScrollGesture(view.container);
    view.scroll(0);
    expect(navigation).toHaveBeenCalledTimes(1);
    view.controls.jumpToLatest("auto");
    expect(navigation).toHaveBeenCalledTimes(2);
    runFrames();
    view.controls.jumpToStartOfMessage("auto");
    expect(navigation).toHaveBeenCalledTimes(3);
  });

  test("restores estimated loading geometry without consuming an anchor absent from a partial preview", async () => {
    const store = useSessionScrollStore.getState();
    store.setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    store.setGeometry("a", { owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["first", "reading", "latest"] });
    const saved = state();
    const view = fixture("owner-a");
    view.layout.complete = false;
    view.layout.messages = [];
    await view.render("a", false);
    expect(view.container.scrollTop).toBe(325);
    view.layout.messages = [{ id: "latest", top: 600, height: 400 }];
    await view.render();
    expect(state("a", "owner-a")).toEqual(saved);
    view.layout.messages.unshift({ id: "reading", top: 420, height: 180 });
    await view.render();
    expect(view.container.scrollTop).toBe(445);
    expect(state("a", "owner-a")).toEqual(saved);
  });

  test.each(["hidden", "fallback", "uncommitted"])("waits for committed transcript geometry despite historyReady (%s)", async (kind) => {
    const store = useSessionScrollStore.getState();
    const key = sessionScrollKey("a", "owner-a");
    store.setManualScroll(key, 125, null, { messageId: "reading", offset: -25 });
    store.setGeometry(key, { owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["first", "reading", "latest"] });
    const saved = state("a", "owner-a");
    const view = fixture("owner-a");
    const messages = view.layout.messages;
    view.layout.transcriptHidden = kind === "hidden";
    view.layout.transcriptCommitted = kind !== "uncommitted";
    view.layout.fallback = kind === "fallback";
    if (kind === "fallback") view.layout.messages = [];
    await view.render();
    view.resize();
    runFrames();
    view.scroll(view.container.scrollTop);
    expect(state("a", "owner-a")).toEqual(saved);
    if (kind === "fallback") expect(view.container.scrollTop).toBe(125);
    view.layout.transcriptHidden = false;
    view.layout.fallback = false;
    view.layout.transcriptCommitted = true;
    view.layout.messages = messages;
    await view.render();
    view.controls.refresh();
    runFrames();
    expect(view.container.scrollTop).toBe(325);
    expect(state("a", "owner-a").anchor).toEqual(saved.anchor);
    expect(frames.size).toBe(0);
  });

  test("an empty history without a list settles without waiting for a transcript", async () => {
    const view = fixture();
    view.layout.transcriptCommitted = false;
    view.layout.messages = [];
    view.layout.height = 200;
    await view.render();
    runFrames();
    expect(view.container.scrollTop).toBe(0);
    expect(state().mode).toBe("stickyBottom");
    view.layout.height = 500;
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(300);
    expect(frames.size).toBe(0);
  });

  test.each(["manual", "stickyBottom"])("does not save fallback clamps after restoring (%s)", async (mode) => {
    if (mode === "manual") useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const view = fixture();
    await view.render();
    const saved = state();
    view.layout.transcriptHidden = true;
    view.layout.fallback = true;
    view.layout.height = 400;
    await view.render();
    view.scroll(0);
    view.resize();
    runFrames();
    expect(state()).toEqual(saved);
    expect(frames.size).toBe(0);
    view.layout.transcriptHidden = false;
    view.layout.fallback = false;
    view.layout.height = 1000;
    await view.render();
    runFrames();
    expect(view.container.scrollTop).toBe(mode === "manual" ? 325 : 800);
    expect(state()).toEqual(saved);
    expect(frames.size).toBe(0);
  });

  test("a gesture during an independent fallback cancels restoration without saving hidden geometry", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const saved = state();
    const view = fixture();
    view.layout.transcriptHidden = true;
    view.layout.fallback = true;
    await view.render();
    view.wheel(80);
    expect(state()).toEqual(saved);
    view.layout.transcriptHidden = false;
    view.layout.fallback = false;
    await view.render();
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(80);
    expect(state()).toMatchObject({ mode: saved.mode, scrollTop: saved.scrollTop, anchor: saved.anchor });
  });

  test("pointer scrolling through hidden content preserves gesture intent for paging after reveal", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const saved = state();
    const load = mock(async () => {});
    const pages = { version: {}, hasOlder: true, hasNewer: false, loading: false, failed: false, load };
    const view = fixture(undefined, { historyPages: pages, windowReady: true });
    view.layout.transcriptHidden = true;
    view.layout.fallback = true;
    await view.render();
    const message = view.container.querySelector("[data-message-id]");
    if (!message) throw new Error("Missing pointer target");
    message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    view.scroll(80);
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    expect(state()).toEqual(saved);
    expect(load).not.toHaveBeenCalled();
    view.layout.transcriptHidden = false;
    view.layout.fallback = false;
    await view.render();
    expect(view.container.scrollTop).toBe(80);
    view.scroll(60);
    expect(load.mock.calls).toEqual([["older"]]);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 60, anchor: { messageId: "first", offset: -60 } });
  });

  test("records complete geometry and nearby IDs without replacing it with partial or zero-sized layout", async () => {
    const view = fixture("owner-a");
    await view.render();
    view.wheel(325);
    expect(state("a", "owner-a").geometry).toEqual({ owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["first", "reading", "latest"] });
    const geometry = state("a", "owner-a").geometry;
    view.layout.complete = false;
    view.layout.height = 1200;
    await view.render();
    view.wheel(350);
    expect(state("a", "owner-a").geometry).toEqual(geometry);
    useSessionScrollStore.getState().setStickyBottom(sessionScrollKey("a", "owner-a"), null);
    flushSessionScrollState();
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ [sessionScrollKey("a", "owner-a")]: { mode: "stickyBottom", geometry } });
  });

  test("two owners with the same session ID keep independent manual positions and geometry", async () => {
    const first = fixture("owner-a");
    const second = fixture("owner-b");
    second.layout.viewportHeight = 320;
    await first.render();
    first.wheel(325);
    const saved = state("a", "owner-a");
    await second.render();
    expect(state("a", "owner-b").mode).toBe("stickyBottom");
    now += 1_000;
    first.resize();
    runFrames();
    expect(first.container.scrollTop).toBe(325);
    expect(state("a", "owner-a")).toEqual(saved);
    second.wheel(120);
    expect(state("a", "owner-b")).toMatchObject({ mode: "manual", scrollTop: 120, geometry: { owner: "owner-b" } });
    first.controls.jumpToLatest("auto");
    runFrames();
    expect(second.container.scrollTop).toBe(120);
    expect(state("a", "owner-b").mode).toBe("manual");
  });

  test("does not consume a legacy anchor against a too-short preview", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const saved = state();
    const view = fixture();
    view.layout.complete = false;
    view.layout.height = 200;
    view.layout.messages = [{ id: "reading", top: 0, height: 100 }];
    await view.render();
    view.scroll(0);
    expect(state()).toEqual(saved);
    view.layout.height = 1000;
    view.layout.messages[0].top = 300;
    await view.render();
    expect(view.container.scrollTop).toBe(325);
    expect(state()).toEqual(saved);
  });

  test("remembers native reflow adjustments without applying a competing scroll", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const view = fixture();
    await view.render();
    expect(view.container.style.overflowAnchor).toBe("auto");
    // Simulate the browser preserving a paragraph as content above it expands
    // inside the same message; the controller only records the native result.
    view.layout.messages[1].height += 80;
    view.layout.messages[2].top += 80;
    view.layout.height += 80;
    view.scroll(405);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 405, anchor: { messageId: "reading", offset: -105 } });
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(405);
  });

  test("waits for authoritative history, ignores empty/live-tail clamping, and restores message-relative position on return", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 900, "latest", { messageId: "reading", offset: -25 });
    const saved = state();
    const view = fixture();
    view.layout.height = 200;
    view.layout.messages = [];
    await view.render("a", false);
    view.scroll(0);
    runFrames();
    view.resize();
    expect(state()).toEqual(saved);

    view.layout.messages = [{ id: "latest", top: 0, height: 100 }];
    await view.render("a", false);
    view.scroll(0);
    expect(state()).toEqual(saved);
    view.layout.height = 1_000;
    view.layout.messages = [{ id: "reading", top: 300, height: 300 }, { id: "latest", top: 600, height: 400 }];
    await view.render();
    expect(view.container.scrollTop).toBe(325);
    expect(state()).toEqual(saved);
    await view.render("b");
    view.layout.messages[0].top += 180;
    view.layout.messages[1].top += 180;
    view.layout.height += 180;
    await view.render("a");
    runFrames();
    view.scroll(view.container.scrollTop);
    expect(view.container.scrollTop).toBe(505);
    expect(state()).toEqual(saved);
  });

  test("leaves manual reflow to native anchoring without competing scroll writes", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const view = fixture();
    await view.render();
    expect(view.container.style.overflowAnchor).toBe("auto");
    // Model a browser-owned adjustment inside the same message. This verifies
    // controller ownership, not the browser's layout or paragraph anchoring.
    view.layout.messages[1].height += 180;
    view.layout.messages[2].top += 180;
    view.layout.height += 180;
    view.scroll(505);
    view.scrollWrites.length = 0;
    view.resize();
    await view.render();
    runFrames();
    expect(view.scrollWrites).toEqual([]);
    expect(view.container.scrollTop).toBe(505);
    expect(view.container.style.overflowAnchor).toBe("auto");
    view.controls.jumpToLatest("auto");
    runFrames();
    expect(view.container.style.overflowAnchor).toBe("none");
    view.controls.jumpToStartOfMessage("auto");
    expect(view.container.style.overflowAnchor).toBe("auto");
    const detached = view.container;
    await view.unmount();
    expect(detached.style.overflowAnchor).toBe("");
    useSessionScrollStore.getState().setStickyBottom("a", null);
    expect(detached.style.overflowAnchor).toBe("");
  });

  test("ignores cancelled frames and observers on rapid switches and unmount", async () => {
    useSessionScrollStore.getState().setManualScroll("b", 325, null, { messageId: "reading", offset: -25 });
    const view = fixture();
    await view.render();
    const staleFrames = [...frames.values()];
    const oldObserver = observers[0];
    const oldControls = view.controls;
    await view.render("b");
    const saved = state("b");
    for (const callback of staleFrames) callback(now);
    oldObserver();
    oldControls.jumpToLatest();
    expect(view.container.scrollTop).toBe(325);
    expect(state("b")).toEqual(saved);
    await view.render("a", false);
    await view.render("b");
    runFrames();
    expect(view.container.scrollTop).toBe(325);
    const detached = view.container;
    const lastFrames = [...frames.values()];
    await view.unmount();
    for (const callback of lastFrames) callback(now);
    view.resize();
    expect(detached.scrollTop).toBe(325);
    expect(state("b")).toEqual(saved);
  });

  test("real input cancels delayed restoration and keeps recording continued momentum", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    const view = fixture();
    await view.render("a", false);
    view.wheel(80);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 325 });
    now += 1_000;
    await view.render();
    runFrames();
    view.resize();
    expect(view.container.scrollTop).toBe(80);
    view.container.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
    view.scroll(400);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 400, anchor: { messageId: "reading", offset: -100 } });
    now += 500;
    view.scroll(420);
    now += 500;
    view.scroll(440);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 440, anchor: { messageId: "reading", offset: -140 } });
    view.container.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    now += 1_000;
    view.scroll(500);
    view.resize();
    expect(view.container.scrollTop).toBe(500);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 500 });
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
  });

  test.each(["pointerup", "pointercancel"])("selection-drag scrolling owns the viewport until %s", async (endEvent) => {
    const view = fixture();
    await view.render();
    const staleFrames = [...frames.values()];
    const message = view.container.querySelector('[data-message-id="latest"]');
    if (!message) throw new Error("Missing selection target");
    message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    now += 1_000;
    view.layout.height += 100;
    view.resize();
    for (const callback of staleFrames) callback(now);
    expect(view.container.scrollTop).toBe(800);
    // Selection extending beyond the viewport generates scroll without a wheel
    // or key event, including while the pointer is outside the transcript.
    view.scroll(350);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 350 });
    expect(view.container.style.overflowAnchor).toBe("auto");
    window.dispatchEvent(new PointerEvent(endEvent, { pointerId: 2 }));
    now += 1_000;
    view.scroll(375);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 375 });
    window.dispatchEvent(new PointerEvent(endEvent, { pointerId: 1 }));
    now += 1_000;
    // Once released, a native layout adjustment can update the manual anchor,
    // but reaching the bottom without fresh input must not enable follow.
    view.scroll(view.layout.height - view.layout.viewportHeight);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 900 });
    view.scrollWrites.length = 0;
    view.resize();
    expect(view.scrollWrites).toEqual([]);
  });

  test.each(["pointerup", "pointercancel"])("non-scrolling clicks resume pending restoration and sticky follow after %s", async (endEvent) => {
    const view = fixture();
    await view.render("a", false);
    // The surface also marks direct viewport presses. They must not leave a
    // permanent loading cancellation when the press never actually scrolls.
    view.container.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    now += 1_000;
    await view.render();
    expect(view.container.scrollTop).toBe(0);
    window.dispatchEvent(new PointerEvent(endEvent, { pointerId: 1 }));
    runFrames();
    expect(view.container.scrollTop).toBe(800);
    expect(state().mode).toBe("stickyBottom");
    expect(view.container.style.overflowAnchor).toBe("none");
    const message = view.container.querySelector('[data-message-id="latest"]');
    if (!message) throw new Error("Missing click target");
    message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 2 }));
    view.layout.height += 100;
    view.resize();
    expect(view.container.scrollTop).toBe(800);
    window.dispatchEvent(new PointerEvent(endEvent, { pointerId: 2 }));
    runFrames();
    expect(view.container.scrollTop).toBe(900);
  });

  test("a focus reveal away from the tail becomes the reading position instead of being undone by follow", async () => {
    const view = fixture();
    await view.render();
    runFrames();
    expect(view.container.scrollTop).toBe(800);
    // Live-tail clamping after content shrinks is not a reveal.
    view.layout.height -= 100;
    view.scroll(700);
    expect(state().mode).toBe("stickyBottom");
    view.layout.height += 100;
    view.scroll(800);
    // Keyboard focus (or scrollIntoView) moves an older message into view
    // without a wheel, key or pointer gesture.
    view.scroll(325);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 325, anchor: { messageId: "reading", offset: -25 } });
    expect(view.container.style.overflowAnchor).toBe("auto");
    const message = view.container.querySelector('[data-message-id="reading"]');
    if (!message) throw new Error("Missing click target");
    message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    runFrames();
    expect(view.container.scrollTop).toBe(325);
    view.scrollWrites.length = 0;
    view.layout.height += 100;
    view.resize();
    runFrames();
    expect(view.scrollWrites).toEqual([]);
    expect(view.container.scrollTop).toBe(325);
  });

  test("a card that shrinks and grows again before its clamp's scroll event arrives keeps following the latest message", async () => {
    const view = fixture(undefined, {}, true);
    await view.render();
    runFrames();
    expect(view.container.scrollTop).toBe(800);
    // A computer step swaps its picture: the transcript shrinks, the browser clamps the
    // view to the new end and the resize observer sees it, but the clamp's scroll event
    // is only delivered on the next frame.
    view.layout.height -= 100;
    view.container.scrollTop = 800;
    expect(view.container.scrollTop).toBe(700);
    view.resize();
    // The new picture (or a permission prompt) grows the transcript before that event.
    view.layout.height += 140;
    await act(async () => { view.container.dispatchEvent(new Event("scroll")); });
    expect(state().mode).toBe("stickyBottom");
    expect(view.container.textContent).not.toContain("Jump to latest");
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(840);
    // A reader who moves away from the end still keeps their place.
    await act(async () => { view.wheel(400); });
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 400 });
    view.layout.height += 60;
    view.resize();
    runFrames();
    expect(view.container.scrollTop).toBe(400);
    expect(view.container.textContent).toContain("Jump to latest");
  });

  test("uses legacy pixels or a missing anchor once without persisting clamps or locking manual mode", async () => {
    for (const anchor of [undefined, { messageId: "evicted", offset: -25 }]) {
      useSessionScrollStore.getState().setManualScroll("a", 900, null, anchor);
      const view = fixture();
      await view.render();
      view.scroll(view.container.scrollTop);
      expect(view.container.scrollTop).toBe(800);
      expect(state()).toMatchObject({ mode: "manual", scrollTop: 900 });
      view.layout.height = 1_200;
      await view.render();
      runFrames();
      expect(view.container.scrollTop).toBe(800);
      expect(state()).toMatchObject({ mode: "manual", scrollTop: 900 });
      view.wheel(150);
      expect(state()).toMatchObject({ mode: "manual", scrollTop: 150 });
      await view.unmount();
    }
  });

  test("keeps sticky streaming and jump controls, but never steals a wheel gesture", async () => {
    const view = fixture();
    await view.render();
    runFrames();
    expect(view.container.scrollTop).toBe(800);
    expect(state()).toMatchObject({ mode: "stickyBottom", topClippedMessageId: "latest" });
    view.layout.height += 100;
    view.resize();
    const stickyFrames = [...frames.values()];
    view.wheel(350);
    for (const callback of stickyFrames) callback(now);
    expect(view.container.scrollTop).toBe(350);
    expect(state()).toMatchObject({ mode: "manual", anchor: { messageId: "reading", offset: -50 } });
    now += 1_000;
    view.layout.height += 100;
    view.resize();
    expect(view.container.scrollTop).toBe(350);
    view.controls.jumpToLatest("auto");
    runFrames();
    expect(view.container.scrollTop).toBe(1_000);
    expect(state().mode).toBe("stickyBottom");
    view.controls.jumpToStartOfMessage("auto");
    expect(view.container.scrollTop).toBe(600);
    expect(state()).toMatchObject({ mode: "manual", anchor: { messageId: "latest", offset: 0 } });
  });

  test("nested scrolling does not cancel restoration or change the session's position", async () => {
    useSessionScrollStore.getState().setManualScroll("a", 325, null);
    const view = fixture();
    await view.render("a", false);
    const nested = view.container.querySelector("[data-scrollable]");
    if (!nested) throw new Error("Missing nested scroll area");
    nested.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    nested.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
    const message = view.container.querySelector('[data-message-id="reading"]');
    if (!message) throw new Error("Missing pointer target");
    message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: false, pointerId: 2 }));
    message.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2, isPrimary: true, pointerId: 3 }));
    await view.render();
    expect(view.container.scrollTop).toBe(325);
    expect(state()).toMatchObject({ mode: "manual", scrollTop: 325 });
  });
});

describe("scroll persistence", () => {
  test("hydrates legacy pixels, legacy geometry and owner-keyed positions after geometry eviction", () => {
    const geometry = { owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["reading"] };
    localStorage.setItem(storageKey, JSON.stringify({
      pixels: { mode: "manual", scrollTop: 125 },
      legacy: { mode: "manual", scrollTop: 325, anchor: { messageId: "reading", offset: -25 }, geometry },
      [sessionScrollKey("a", "owner-a")]: { mode: "manual", scrollTop: 450, owner: "owner-a", anchor: { messageId: "reading", offset: -150 } },
    }));
    useSessionScrollStore.setState({ sessions: readPersistedSessionScrollState() });
    const store = useSessionScrollStore.getState();
    expect(store.sessions.pixels).toMatchObject({ mode: "manual", scrollTop: 125 });
    expect(store.sessions.legacy).toMatchObject({ mode: "manual", owner: "owner-a", geometry });
    store.claimOwner("legacy", "owner-b");
    expect(state("legacy", "owner-b").mode).toBe("stickyBottom");
    store.claimOwner("legacy", "owner-a");
    expect(state("legacy", "owner-a")).toMatchObject({ mode: "manual", scrollTop: 325, anchor: { messageId: "reading", offset: -25 } });
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", scrollTop: 450, owner: "owner-a" });
    expect(state("a", "owner-b").mode).toBe("stickyBottom");
    flushSessionScrollState();
  });

  test.each([undefined, { messageId: "reading", offset: -25 }])("claims a geometry-free legacy position once without losing its pixels or anchor (%j)", (anchor) => {
    const store = useSessionScrollStore.getState();
    store.setManualScroll("a", 325, null, anchor);
    const saved = state();
    expect(state("a", "owner-a")).toEqual(saved);
    store.claimOwner("a", "owner-a");
    store.claimOwner("a", "owner-b");
    expect(state("a", "owner-a")).toEqual({ ...saved, owner: "owner-a" });
    expect(state("a", "owner-b").mode).toBe("stickyBottom");
    expect(useSessionScrollStore.getState().sessions.a).toBeUndefined();
    flushSessionScrollState();
    const persisted = JSON.parse(localStorage.getItem(storageKey)!);
    expect(persisted[sessionScrollKey("a", "owner-a")]).toEqual({ mode: "manual", scrollTop: 325, owner: "owner-a", ...(anchor ? { anchor } : {}) });
    expect(persisted.a).toBeUndefined();
  });

  test("legacy geometry can only migrate to its recorded owner and cannot overwrite a newer position", () => {
    const store = useSessionScrollStore.getState();
    store.setManualScroll("a", 325, null, { messageId: "reading", offset: -25 });
    store.setGeometry("a", { owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["reading"] });
    expect(state("a", "owner-b").mode).toBe("stickyBottom");
    store.claimOwner("a", "owner-b");
    expect(useSessionScrollStore.getState().sessions.a).toBeDefined();
    store.setManualScroll(sessionScrollKey("a", "owner-a"), 100, null);
    store.claimOwner("a", "owner-a");
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", scrollTop: 100 });
    expect(useSessionScrollStore.getState().sessions.a).toBeUndefined();
  });

  test("geometry eviction retains position ownership across persistence and cannot leak to another owner", () => {
    const store = useSessionScrollStore.getState();
    const key = sessionScrollKey("a", "owner-a");
    store.setManualScroll(key, 325, null, { messageId: "reading", offset: -25 });
    for (let index = 0; index < 65; index++) {
      const owner = index === 0 ? "owner-a" : `owner-${index}`;
      store.setGeometry(sessionScrollKey("a", owner), { owner, scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["reading"] });
    }
    expect(Object.values(useSessionScrollStore.getState().sessions).filter((entry) => entry.geometry)).toHaveLength(64);
    expect(state("a", "owner-a").geometry).toBeUndefined();
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", scrollTop: 325, anchor: { messageId: "reading", offset: -25 } });
    expect(state("a", "new-owner").mode).toBe("stickyBottom");
    flushSessionScrollState();
    expect(JSON.parse(localStorage.getItem(storageKey)!)[key]).toEqual({ mode: "manual", scrollTop: 325, owner: "owner-a", anchor: { messageId: "reading", offset: -25 } });
  });

  test("evicting unclaimed legacy geometry does not make its position ownerless", () => {
    const store = useSessionScrollStore.getState();
    store.setManualScroll("a", 325, null);
    store.setGeometry("a", { owner: "owner-a", scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["reading"] });
    for (let index = 0; index < 64; index++) {
      const owner = `other-${index}`;
      store.setGeometry(sessionScrollKey("a", owner), { owner, scrollHeight: 1000, viewportWidth: 500, before: 0, after: 0, messageIds: ["reading"] });
    }
    expect(state().geometry).toBeUndefined();
    store.claimOwner("a", "owner-b");
    expect(state("a", "owner-b").mode).toBe("stickyBottom");
    store.claimOwner("a", "owner-a");
    expect(state("a", "owner-a")).toMatchObject({ mode: "manual", scrollTop: 325, owner: "owner-a" });
  });

  test("coalesces hot scroll writes, keeps memory immediate and does not persist clipped-message controls", () => {
    const writes = observeStorageWrites();
    const store = useSessionScrollStore.getState();
    for (let top = 0; top < 100; top++) store.setManualScroll("a", top, null, { messageId: "reading", offset: -top });
    expect(state()).toMatchObject({ scrollTop: 99, anchor: { offset: -99 } });
    expect(writes).not.toHaveBeenCalled();
    jest.advanceTimersByTime(249);
    expect(writes).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({
      a: { mode: "manual", scrollTop: 99, anchor: { messageId: "reading", offset: -99 } },
    });
    store.setTopClippedMessageId("a", "latest");
    jest.advanceTimersByTime(500);
    expect(state().topClippedMessageId).toBe("latest");
    expect(writes).toHaveBeenCalledTimes(1);
  });

  test("flushes current memory on session switch, visibility loss, pagehide and unmount", async () => {
    const view = fixture();
    await view.render();
    const writes = observeStorageWrites();
    view.wheel(325);
    await view.render("b");
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ a: { mode: "manual", scrollTop: 325 } });
    view.wheel(200);
    window.dispatchEvent(new Event("pagehide"));
    expect(writes).toHaveBeenCalledTimes(2);
    view.wheel(250);
    const visibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    if (visibilityState) Object.defineProperty(document, "visibilityState", visibilityState);
    else Reflect.deleteProperty(document, "visibilityState");
    expect(writes).toHaveBeenCalledTimes(3);
    view.wheel(300);
    await view.unmount();
    expect(writes).toHaveBeenCalledTimes(4);
    jest.advanceTimersByTime(1_000);
    expect(writes).toHaveBeenCalledTimes(4);
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ b: { mode: "manual", scrollTop: 300 } });
  });
});
