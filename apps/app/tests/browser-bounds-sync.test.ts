import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

let boundsSyncMod: typeof import("../src/react-app/domains/session/panel/browser-bounds-sync");

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";

beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  boundsSyncMod = await import("../src/react-app/domains/session/panel/browser-bounds-sync");
});

afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister();
});

afterEach(() => {
  document.body.innerHTML = "";
});

test("fullscreen media hides the native browser until exit, even without a resize", async () => {
  const { computeBrowserBounds, createBrowserBoundsSync, observeBrowserBounds } = boundsSyncMod;
  const content = document.body.appendChild(document.createElement("div"));
  content.getBoundingClientRect = () => new DOMRect(300, 20, 400, 400);
  const video = document.body.appendChild(document.createElement("video"));
  const calls: string[] = [];
  const sync = createBrowserBoundsSync({
    show: async () => { calls.push("show"); },
    hide: async () => { calls.push("hide"); },
  }, "session", (error) => { throw error; });
  const measure = () => sync.sync(computeBrowserBounds(content), 1, false);
  const watcher = observeBrowserBounds({
    content, view: window, extendedOccluders: false,
    onSync: measure, onInvalidate: sync.invalidate,
  });
  const original = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
  const fullscreen = async (element: Element | null) => {
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: element });
    document.dispatchEvent(new Event("fullscreenchange"));
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  };
  try {
    measure();
    await fullscreen(document.documentElement);
    expect(calls).toEqual(["show"]);
    await fullscreen(video);
    expect(calls).toEqual(["show", "hide"]);
    await fullscreen(null);
    expect(calls).toEqual(["show", "hide", "show"]);
  } finally {
    watcher.dispose();
    sync.dispose();
    if (original) Object.defineProperty(document, "fullscreenElement", original);
    else Reflect.deleteProperty(document, "fullscreenElement");
  }
});

test("side-panel browser hides only for overlapping visible menus, but still hides for an open dialog anywhere", async () => {
  const { hasNativeBrowserOccluder } = await import("../src/react-app/domains/session/panel/utils");
  const raf = createFakeAnimationFrames();
  const originalRaf = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = raf.requestAnimationFrame;
  window.cancelAnimationFrame = raf.cancelAnimationFrame;
  const content = document.body.appendChild(document.createElement("div"));
  const options = { bounds: { x: 300, y: 20, width: 400, height: 400 }, exclude: null, doc: document };
  const outcomes: boolean[] = [];
  const watcher = boundsSyncMod.observeBrowserBounds({
    content, view: window, extendedOccluders: false,
    onSync: () => { outcomes.push(hasNativeBrowserOccluder(options)); },
    onInvalidate: () => {},
  });
  const menu = document.createElement("div");
  let rect = new DOMRect(20, 20, 180, 100);
  menu.getBoundingClientRect = () => rect;
  Object.defineProperty(menu, "getClientRects", { value: () => [rect] });
  menu.setAttribute("role", "menu");
  const flush = async () => { await Promise.resolve(); raf.flush(); };
  try {
    document.body.append(menu);
    await flush();
    expect(outcomes).toEqual([false]);
    rect = new DOMRect(250, 20, 180, 100);
    menu.style.left = "250px";
    await flush();
    expect(outcomes).toEqual([false, true]);
    menu.setAttribute("aria-hidden", "true");
    await flush();
    menu.remove();
    await flush();
    const popup = document.createElement("div");
    popup.setAttribute("role", "listbox");
    Object.defineProperty(popup, "getClientRects", { value: () => [rect] });
    popup.getBoundingClientRect = () => rect;
    document.body.append(popup);
    expect(hasNativeBrowserOccluder(options)).toBe(false);
    expect(hasNativeBrowserOccluder({ ...options, extendedOccluders: true })).toBe(true);
    popup.setAttribute("role", "dialog");
    rect = new DOMRect(0, 0, 100, 100);
    await flush();
    expect(outcomes).toEqual([false, true, false, false, true]);
  } finally {
    watcher.dispose();
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancel;
  }
});

function createFakeAnimationFrames() {
  let nextId = 1;
  const queued = new Map<number, FrameRequestCallback>();
  const requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queued.set(id, cb);
    return id;
  };
  const cancelAnimationFrame = (id: number) => {
    queued.delete(id);
  };
  const flush = () => {
    const batch = [...queued.values()];
    queued.clear();
    for (const cb of batch) cb(performance.now());
  };
  return { requestAnimationFrame, cancelAnimationFrame, flush, pendingCount: () => queued.size };
}

test("observeBrowserBounds stops scheduling animation frames when idle and reacts to overlays, ancestor mutations, and invalidation", async () => {
  const raf = createFakeAnimationFrames();
  const originalRaf = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = raf.requestAnimationFrame;
  window.cancelAnimationFrame = raf.cancelAnimationFrame;

  const container = document.createElement("div");
  const content = document.createElement("div");
  const chatSibling = document.createElement("div");
  container.append(content);
  document.body.append(chatSibling, container);

  let syncCount = 0;
  let invalidateCount = 0;

  const watcher = boundsSyncMod.observeBrowserBounds({
    content,
    view: window,
    extendedOccluders: false,
    onSync: () => { syncCount += 1; },
    onInvalidate: () => { invalidateCount += 1; },
  });

  try {
    // Initial scheduled sync runs once and does NOT loop when idle.
    watcher.schedule();
    expect(raf.pendingCount()).toBe(1);
    raf.flush();
    expect(syncCount).toBe(1);
    expect(raf.pendingCount()).toBe(0);

    // Irrelevant sibling mutations (like chat streaming) do not schedule syncs.
    const chatMessage = document.createElement("p");
    chatMessage.textContent = "streaming token";
    chatSibling.append(chatMessage);
    await Promise.resolve();
    expect(raf.pendingCount()).toBe(0);

    // Scrolling an unrelated sibling does not schedule syncs.
    chatSibling.dispatchEvent(new Event("scroll", { bubbles: false }));
    expect(raf.pendingCount()).toBe(0);

    // Adding an occluding dialog schedules a single sync.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    await Promise.resolve();
    expect(raf.pendingCount()).toBe(1);
    raf.flush();
    expect(syncCount).toBe(2);
    expect(raf.pendingCount()).toBe(0);

    // Toggling an attribute on the dialog schedules a sync.
    dialog.setAttribute("aria-hidden", "true");
    await Promise.resolve();
    expect(raf.pendingCount()).toBe(1);
    raf.flush();
    expect(syncCount).toBe(3);

    // Removing the dialog schedules a sync.
    dialog.remove();
    await Promise.resolve();
    expect(raf.pendingCount()).toBe(1);
    raf.flush();
    expect(syncCount).toBe(4);

    // Mutating an ancestor of the browser content schedules a sync.
    container.setAttribute("hidden", "");
    await Promise.resolve();
    expect(raf.pendingCount()).toBe(1);
    raf.flush();
    expect(syncCount).toBe(5);

    // Window invalidation event invalidates and schedules a sync.
    window.dispatchEvent(new Event("openwork:browser:bounds-invalidated"));
    expect(invalidateCount).toBe(1);
    expect(raf.pendingCount()).toBe(1);
    raf.flush();
    expect(syncCount).toBe(6);
    expect(raf.pendingCount()).toBe(0);
  } finally {
    watcher.dispose();
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancel;
  }
});

test("createBrowserBoundsSync triggers onShowSettled when bounds change while show is in flight", async () => {
  let resolveShow: ((value: boolean) => void) | null = null;
  const calls: string[] = [];
  let settledCount = 0;

  const sync = boundsSyncMod.createBrowserBoundsSync(
    {
      show: (bounds) => {
        calls.push(`show:${bounds.width}x${bounds.height}`);
        return new Promise<boolean>((resolve) => { resolveShow = resolve; });
      },
      setBounds: (bounds) => {
        calls.push(`setBounds:${bounds.width}x${bounds.height}`);
        return Promise.resolve(true);
      },
      hide: () => {
        calls.push("hide");
        return Promise.resolve();
      },
    },
    "session-1",
    () => {},
    undefined,
    () => { settledCount += 1; },
  );

  sync.sync({ x: 0, y: 0, width: 400, height: 600 }, 2, false);
  expect(calls).toEqual(["show:400x600"]);

  // Panel resizes before show() settles: hides stale geometry and marks resync needed.
  sync.sync({ x: 0, y: 0, width: 520, height: 600 }, 2, false);
  expect(calls).toEqual(["show:400x600", "hide"]);
  expect(settledCount).toBe(0);

  resolveShow?.(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(settledCount).toBe(1);

  // Follow-up sync now sends the latest bounds.
  sync.sync({ x: 0, y: 0, width: 520, height: 600 }, 2, false);
  expect(calls).toEqual(["show:400x600", "hide", "show:520x600"]);
  resolveShow?.(true);
  await Promise.resolve();
  await Promise.resolve();
  // Normal completion without changes does not trigger another resync.
  expect(settledCount).toBe(1);
});

test("ordinary resize bursts reuse unchanged geometry and leave native invalidation explicit", () => {
  const raf = createFakeAnimationFrames();
  const originalRaf = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = raf.requestAnimationFrame;
  window.cancelAnimationFrame = raf.cancelAnimationFrame;
  const originalObserver = window.ResizeObserver;
  let deliverResize = () => {};
  Reflect.set(window, "ResizeObserver", class {
    constructor(callback: () => void) { deliverResize = callback; }
    observe() {}
    disconnect() {}
  });
  let invalidations = 0;
  let syncs = 0;
  const watcher = boundsSyncMod.observeBrowserBounds({
    content: document.body, view: window, extendedOccluders: false,
    onSync: () => { syncs++; }, onInvalidate: () => { invalidations++; },
  });
  try {
    for (let i = 0; i < 10; i++) window.dispatchEvent(new Event("resize"));
    raf.flush();
    expect(syncs).toBe(1);
    expect(invalidations).toBe(0);
    window.dispatchEvent(new Event("resize"));
    deliverResize();
    expect(syncs).toBe(2);
    raf.flush();
    expect(syncs).toBe(2);
  } finally {
    Reflect.set(window, "ResizeObserver", originalObserver);
    watcher.dispose();
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancel;
  }
});
