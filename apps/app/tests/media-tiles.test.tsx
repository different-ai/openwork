import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MediaTile } from "../src/react-app/domains/session/surface/chat-media/media-tiles";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { MediaTiles } = await import("../src/react-app/domains/session/surface/chat-media/media-tiles");

const intersect = new Set<() => void>();
class TestIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "0px";
  readonly scrollMargin = "0px";
  readonly thresholds = [0];
  private readonly targets = new Set<Element>();

  constructor(private readonly callback: IntersectionObserverCallback) {}

  private readonly enter = () => {
    const bounds = new DOMRect(0, 0, 200, 120);
    this.callback([...this.targets].map((target) => ({
      target, time: 0, isIntersecting: true, intersectionRatio: 1,
      boundingClientRect: bounds, intersectionRect: bounds, rootBounds: bounds,
    })), this);
  };

  observe(target: Element) {
    this.targets.add(target);
    intersect.add(this.enter);
  }

  unobserve(target: Element) {
    this.targets.delete(target);
    if (!this.targets.size) intersect.delete(this.enter);
  }

  disconnect() {
    this.targets.clear();
    intersect.delete(this.enter);
  }

  takeRecords() { return []; }
}

let root: Root | null = null;
let host: HTMLDivElement;
let videos: HTMLVideoElement[];
let restoreCreateElement: () => void;
const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");

beforeEach(() => {
  Reflect.set(globalThis, "IntersectionObserver", TestIntersectionObserver);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  videos = [];
  const createElement = document.createElement.bind(document);
  const created = spyOn(document, "createElement").mockImplementation((tag, options) => {
    const element = createElement(tag, options);
    if (element instanceof HTMLVideoElement) videos.push(element);
    return element;
  });
  restoreCreateElement = () => created.mockRestore();
});

afterEach(async () => {
  await unmount();
  restoreCreateElement();
  host.remove();
  intersect.clear();
  if (originalObserver) Object.defineProperty(globalThis, "IntersectionObserver", originalObserver);
  else Reflect.deleteProperty(globalThis, "IntersectionObserver");
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected fixture element or reference");
  return value;
}

function clip(name: string) {
  const url = `http://localhost/${name}`;
  const release = mock(() => {});
  const load = mock<MediaTile["load"]>(async () => ({ url, release }));
  return { item: { key: name, name, kind: "video" as const, load }, url, release, load };
}

async function render(items: MediaTile[], onOpen?: () => void) {
  await act(async () => root?.render(<MediaTiles items={items} onOpen={onOpen} />));
}

async function unmount() {
  await act(async () => root?.unmount());
  root = null;
}

async function enterViewport() {
  await act(async () => { for (const enter of [...intersect]) enter(); });
}

function preview(url: string) {
  return required(videos.find((video) => video.src === url));
}

function setVideoDimensions(video: HTMLVideoElement, width: number, height: number) {
  Object.defineProperties(video, {
    videoWidth: { value: width, configurable: true },
    videoHeight: { value: height, configurable: true },
  });
}

async function mediaEvent(video: HTMLVideoElement, event: string) {
  await act(async () => { video.dispatchEvent(new window.Event(event)); });
}

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function visibleTiles() {
  return [...host.querySelectorAll<HTMLButtonElement>("button[data-openwork-media-tile]")].filter((button) => {
    for (let element: HTMLElement | null = button; element && element !== host; element = element.parentElement) {
      const style = window.getComputedStyle(element);
      if (element.hidden || style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  });
}

function tileLabels() {
  return visibleTiles().map((tile) => tile.getAttribute("aria-label"));
}

test("loads near the viewport and shows a tile only after the first video frame", async () => {
  const cut = clip("cut.mp4");
  await render([cut.item]);
  expect(cut.load).not.toHaveBeenCalled();
  expect(visibleTiles()).toHaveLength(0);
  await enterViewport();
  expect(cut.load).toHaveBeenCalledTimes(1);
  expect(visibleTiles()).toHaveLength(0);

  const video = preview(cut.url);
  setVideoDimensions(video, 640, 360);
  await mediaEvent(video, "loadedmetadata");
  expect(visibleTiles()).toHaveLength(0);
  await mediaEvent(video, "loadeddata");
  expect(tileLabels()).toEqual(["Play cut.mp4"]);
});

test("source rejection, media errors, and audio-only files do not produce tiles", async () => {
  const missing = mock<MediaTile["load"]>(async () => { throw new Error("Missing video"); });
  const broken = clip("broken.mp4");
  const audio = clip("audio.mp4");
  await render([{ key: "missing", name: "missing.mp4", kind: "video", load: missing }, broken.item, audio.item]);
  await enterViewport();
  expect(missing).toHaveBeenCalledTimes(1);
  await mediaEvent(preview(broken.url), "error");
  const video = preview(audio.url);
  setVideoDimensions(video, 0, 0);
  await mediaEvent(video, "loadeddata");
  expect(visibleTiles()).toHaveLength(0);
});

test("a preview holds its space from the first paint, and a missing file does not hold it twice", async () => {
  const waiting = () => [...host.querySelectorAll("[data-openwork-media-waiting]")].map((element) => element.textContent);
  const cut = clip("held.mp4");
  const gone = { key: "gone.mp4", missingFileKey: "session/gone.mp4", name: "gone.mp4", kind: "video" as const, load: async () => { throw new Error("Missing video"); } };
  await render([cut.item, gone]);
  expect(waiting()).toEqual(["held.mp4", "gone.mp4"]);
  await enterViewport();
  expect(waiting()).toEqual(["held.mp4"]);
  const video = preview(cut.url);
  setVideoDimensions(video, 640, 360);
  await mediaEvent(video, "loadeddata");
  expect(waiting()).toEqual([]);
  expect(tileLabels()).toEqual(["Play held.mp4"]);
  await unmount();
  root = createRoot(host);
  await render([cut.item, gone]);
  expect(waiting()).toEqual(["held.mp4"]);
});

test("new arrays and load functions do not reload an item with the same key", async () => {
  const cut = clip("cut.mp4");
  await render([cut.item]);
  await enterViewport();
  const video = preview(cut.url);
  setVideoDimensions(video, 640, 360);
  await mediaEvent(video, "loadeddata");

  const replacement = clip(cut.item.name);
  await render([replacement.item]);
  await enterViewport();
  expect(cut.load).toHaveBeenCalledTimes(1);
  expect(replacement.load).not.toHaveBeenCalled();
  expect(cut.release).not.toHaveBeenCalled();
  expect(tileLabels()).toEqual(["Play cut.mp4"]);
});

test("releases a removed item's source and releases remaining sources on unmount", async () => {
  const removed = clip("removed.mp4");
  const retained = clip("retained.mp4");
  await render([removed.item, retained.item]);
  await enterViewport();
  for (const clip of [removed, retained]) {
    const video = preview(clip.url);
    setVideoDimensions(video, 640, 360);
    await mediaEvent(video, "loadeddata");
  }
  expect(visibleTiles()).toHaveLength(2);

  await render([retained.item]);
  expect(removed.release).toHaveBeenCalledTimes(1);
  expect(retained.release).not.toHaveBeenCalled();
  expect(tileLabels()).toEqual(["Play retained.mp4"]);
  await unmount();
  expect(removed.release).toHaveBeenCalledTimes(1);
  expect(retained.release).toHaveBeenCalledTimes(1);
});

test("aborts a pending load on unmount", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<MediaTile["load"]>>>();
  const load = mock<MediaTile["load"]>(() => pending.promise);
  await render([{ key: "pending", name: "pending.mp4", kind: "video", load }]);
  await enterViewport();
  expect(load).toHaveBeenCalledTimes(1);
  const signal = required(load.mock.calls[0]?.[0]);
  expect(signal.aborted).toBe(false);
  await unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { pending.reject(new Error("Load aborted")); });
});

test("shows six tiles, then reveals all eight after Show 2 more", async () => {
  const clips = Array.from({ length: 8 }, (_, index) => clip(`cut-${index + 1}.mp4`));
  const labels = clips.map(({ item }) => `Play ${item.name}`);
  await render(clips.map(({ item }) => item));
  await enterViewport();
  const framed = new Set<HTMLVideoElement>();
  async function loadPreviewFrames() {
    for (let index = 0; index < clips.length; index++) {
      const video = videos.find((video) => video.src && !framed.has(video));
      if (!video) break;
      framed.add(video);
      setVideoDimensions(video, 640, 360);
      await mediaEvent(video, "loadeddata");
    }
  }
  await loadPreviewFrames();
  expect(tileLabels()).toEqual(labels.slice(0, 6));
  const showMore = () => [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Show 2 more");
  await click(required(showMore()));
  await loadPreviewFrames();
  expect(tileLabels()).toEqual(labels);
  expect(showMore()).toBeUndefined();
});

test("opening the second tile calls onOpen and shows its name in the viewer", async () => {
  const first = clip("first.mp4");
  const second = clip("second.mp4");
  const onOpen = mock(() => {});
  const viewer = () => document.querySelector("[data-openwork-media-viewer]");
  await render([first.item, second.item], onOpen);
  await enterViewport();
  for (const clip of [first, second]) {
    const video = preview(clip.url);
    setVideoDimensions(video, 640, 360);
    await mediaEvent(video, "loadeddata");
  }
  expect(onOpen).not.toHaveBeenCalled();
  expect(viewer()).toBeNull();
  await click(required(visibleTiles().find((tile) => tile.getAttribute("aria-label") === "Play second.mp4")));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(required(viewer()).textContent).toContain("second.mp4");
  expect(required(viewer()).querySelector("video")?.src).toBe(second.url);
});
