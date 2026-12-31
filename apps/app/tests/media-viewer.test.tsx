import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { MediaViewerItem } from "../src/components/ui/media-viewer";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { MediaViewer } = await import("../src/components/ui/media-viewer");

const items: MediaViewerItem[] = [
  { key: "intro", name: "Intro.mp4", url: "https://example.test/intro.mp4", kind: "video" },
  { key: "scene", name: "Second scene.webm", url: "https://example.test/scene.webm", kind: "video" },
  { key: "credits", name: "Credits.mov", url: "https://example.test/credits.mov", kind: "video" },
];
const viewerSelector = "[data-openwork-media-viewer]";
const previousLabel = "Previous";
const nextLabel = "Next";

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function render(index: number | null, onIndexChange: (index: number | null) => void, videos = items) {
  await act(async () => root?.render(<MediaViewer items={videos} index={index} onIndexChange={onIndexChange} />));
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected viewer element");
  return value;
}

function viewer() {
  return required(document.querySelector<HTMLElement>(viewerSelector));
}

function findButton(label: string) {
  return Array.from(viewer().querySelectorAll("button"))
    .find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label);
}

async function click(button: HTMLButtonElement) {
  await act(async () => { button.click(); });
}

async function press(element: HTMLElement, key: string, modifiers: EventModifierInit = {}) {
  const event = new window.KeyboardEvent("keydown", { ...modifiers, key, bubbles: true, cancelable: true });
  await act(async () => { element.dispatchEvent(event); });
  return event;
}

describe("MediaViewer", () => {
  test("renders nothing when closed", async () => {
    const onIndexChange = mock();
    await render(null, onIndexChange);
    expect(host.childNodes).toHaveLength(0);
    expect(document.querySelector(viewerSelector)).toBeNull();
    expect(document.querySelector("video")).toBeNull();
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  test("shows the selected file name, source and position", async () => {
    await render(1, mock());
    const popup = viewer();
    const video = required(popup.querySelector("video"));
    expect(popup.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Second scene.webm");
    expect(video.getAttribute("src")).toBe("https://example.test/scene.webm");
    expect(video.controls).toBe(true);
    expect(video.hasAttribute("autoplay")).toBe(true);
    expect(popup.textContent).toContain("2 / 3");
  });

  test("Next and Previous buttons and arrow keys request the adjacent index", async () => {
    const onIndexChange = mock<(index: number | null) => void>();
    await render(1, onIndexChange);
    await click(required(findButton(nextLabel)));
    await click(required(findButton(previousLabel)));
    await press(viewer(), "ArrowRight");
    await press(viewer(), "ArrowLeft");
    expect(onIndexChange.mock.calls).toEqual([[2], [0], [2], [0]]);
  });

  test("an arrow key pressed before focus reaches the viewer still moves", async () => {
    const onIndexChange = mock<(index: number | null) => void>();
    await render(1, onIndexChange);
    await press(document.body, "ArrowLeft");
    await render(null, onIndexChange);
    await press(document.body, "ArrowLeft");
    expect(onIndexChange.mock.calls).toEqual([[0]]);
  });

  test("disables the unavailable direction and does not wrap at either end", async () => {
    const onIndexChange = mock();
    await render(0, onIndexChange);
    expect(required(findButton(previousLabel)).disabled).toBe(true);
    expect(required(findButton(nextLabel)).disabled).toBe(false);
    await click(required(findButton(previousLabel)));
    await press(viewer(), "ArrowLeft");
    await render(2, onIndexChange);
    expect(required(findButton(nextLabel)).disabled).toBe(true);
    expect(required(findButton(previousLabel)).disabled).toBe(false);
    await click(required(findButton(nextLabel)));
    await press(viewer(), "ArrowRight");
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  test("leaves arrows on the video available to native playback controls", async () => {
    const onIndexChange = mock();
    await render(1, onIndexChange);
    const video = required(viewer().querySelector("video"));
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      expect((await press(video, key)).defaultPrevented).toBe(false);
    }
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  test("ignores arrows with Alt, Control, Meta or Shift held", async () => {
    const onIndexChange = mock();
    await render(1, onIndexChange);
    for (const modifiers of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      for (const key of ["ArrowLeft", "ArrowRight"]) {
        expect((await press(viewer(), key, modifiers)).defaultPrevented).toBe(false);
      }
    }
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  test("omits navigation and position for a single video", async () => {
    const onIndexChange = mock();
    await render(0, onIndexChange, items.slice(0, 1));
    expect(viewer().querySelector("video")).not.toBeNull();
    expect(findButton(previousLabel)).toBeUndefined();
    expect(findButton(nextLabel)).toBeUndefined();
    expect(viewer().textContent).not.toMatch(/1\s*\/\s*1/);
    await press(viewer(), "ArrowLeft");
    await press(viewer(), "ArrowRight");
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  test("the close button requests a null index", async () => {
    const onIndexChange = mock<(index: number | null) => void>();
    await render(1, onIndexChange);
    await click(required(findButton("Close")));
    expect(onIndexChange.mock.calls).toEqual([[null]]);
  });

  test("Escape requests a null index", async () => {
    const onIndexChange = mock<(index: number | null) => void>();
    await render(1, onIndexChange);
    await press(viewer(), "Escape");
    expect(onIndexChange.mock.calls).toEqual([[null]]);
  });
});

test("only offers the full original for download and releases it on navigation", async () => {
  const original = Promise.withResolvers<Blob>();
  const loadOriginal = mock((_signal: AbortSignal) => original.promise);
  const gallery: MediaViewerItem[] = [{ key: "photo", name: "photo.jpg", kind: "image", url: "blob:small", loadOriginal }, ...items];
  await render(0, mock(), gallery);
  expect(viewer().querySelector("img")?.getAttribute("src")).toBe("blob:small");
  expect(viewer().querySelector("a[download]")).toBeNull();
  await act(async () => original.resolve(new Blob(["full quality"])));
  const src = required(viewer().querySelector("img")).src;
  expect(src).not.toBe("blob:small");
  expect(viewer().querySelector("a[download]")?.getAttribute("href")).toBe(src);
  await render(1, mock(), gallery);
  expect(loadOriginal.mock.calls[0]?.[0].aborted).toBe(true);
  await render(0, mock(), gallery);
  expect(loadOriginal).toHaveBeenCalledTimes(2);
  expect(required(viewer().querySelector("img")).src).not.toBe(src);
});
