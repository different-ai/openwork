import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const previousObserver = Reflect.get(globalThis, "IntersectionObserver");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const observers = new Set<ViewportObserver>();

class ViewportObserver {
  private readonly targets = new Set<Element>();

  constructor(private readonly deliver: (entries: Pick<IntersectionObserverEntry, "target" | "isIntersecting">[]) => void) {
    observers.add(this);
  }

  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }

  enterViewport() {
    if (this.targets.size) this.deliver([...this.targets].map((target) => ({ target, isIntersecting: true })));
  }
}
Reflect.set(globalThis, "IntersectionObserver", ViewportObserver);

const { MarkdownBlock } = await import("../src/components/markdown/markdown");
const { ChatMedia } = await import("../src/react-app/domains/session/surface/chat-media/chat-media");
const { OpenTargetProvider } = await import("../src/lib/target-provider");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");

const clips = [
  { label: "Opening shot", name: "opening.mp4" },
  { label: "Wide angle", name: "wide.mp4" },
  { label: "Close-up", name: "close.mp4" },
  { label: "Final take", name: "final.mp4" },
].map((clip) => ({ ...clip, url: `https://example.test/clips/${clip.name}` }));
const clipUrl = "https://example.test/clips/opening.mp4";
const clipLink = `[Opening shot](${clipUrl})`;
const tableMarkdown = [
  "| Clip |",
  "| --- |",
  ...clips.map(({ label, url }) => `| [${label}](${url}) |`),
].join("\n");
const cardRow = "[data-openwork-media-tiles]";
const card = "[data-openwork-media-tile]";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  observers.clear();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  Reflect.set(globalThis, "IntersectionObserver", previousObserver);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function render(text: string, { streaming = false, enabled = true } = {}) {
  const markdown = <MarkdownBlock text={text} streaming={streaming} />;
  await act(async () => root.render(
    <PlatformProvider value={createDefaultPlatform()}>
      <OpenTargetProvider workspaceRoot="/Users/test/workspace" openTargets={[]} onOpenTarget={() => {}} unifiedFileActionsEnabled={false}>
        {enabled ? <ChatMedia>{markdown}</ChatMedia> : markdown}
      </OpenTargetProvider>
    </PlatformProvider>,
  ));
}

function required<T>(element: T | null | undefined): T {
  if (element == null) throw new Error("Expected fixture element");
  return element;
}

async function enterViewport() {
  await act(async () => {
    for (const observer of [...observers]) observer.enterViewport();
  });
}

async function loadFrames(videos: Iterable<HTMLVideoElement>) {
  await act(async () => {
    for (const video of videos) {
      Object.defineProperties(video, {
        videoWidth: { value: 640 },
        videoHeight: { value: 360 },
        duration: { value: 12 },
        readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
      });
      video.dispatchEvent(new window.Event("loadedmetadata"));
      video.dispatchEvent(new window.Event("loadeddata"));
    }
  });
}

function tileVideos() {
  return [...host.querySelectorAll<HTMLVideoElement>(`${card} video`)];
}

async function loadCardFrames() {
  await enterViewport();
  const loaded = new Set<HTMLVideoElement>();
  for (let batch = 0; batch < clips.length; batch++) {
    const pending = [...host.querySelectorAll<HTMLVideoElement>(`${cardRow} video`)].filter((video) => !loaded.has(video));
    if (!pending.length) return;
    pending.forEach((video) => loaded.add(video));
    await loadFrames(pending);
  }
}

test("a four-clip table keeps its link labels and puts the tiles below the table", async () => {
  await render(tableMarkdown);
  await loadCardFrames();

  const table = required(host.querySelector("table"));
  const links = [...table.querySelectorAll("td a")];
  expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual(clips.map(({ label, url }) => [label, url]));
  expect(table.querySelector("video")).toBeNull();
  expect(table.querySelector(card)).toBeNull();

  const row = required(host.querySelector(cardRow));
  expect(table.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(row.contains(table)).toBe(false);
  expect(table.contains(row)).toBe(false);
  expect([...row.querySelectorAll(card)].map((tile) => tile.getAttribute("aria-label"))).toEqual(clips.map(({ name }) => `Play ${name}`));
  expect(tileVideos()).toHaveLength(4);
});

test("duplicate video links keep their labels but share one tile", async () => {
  await render(`${clipLink}\n\n[Watch again](${clipUrl})`);
  await loadCardFrames();

  expect([...host.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["Opening shot", "Watch again"]);
  expect(host.querySelectorAll(card)).toHaveLength(1);
});

test("an inline-code video mention stays code and creates no tile", async () => {
  await render(`Name: \`${clipUrl}\`.`);
  await loadCardFrames();

  const code = required(host.querySelector("code"));
  expect(code.textContent).toBe(clipUrl);
  expect(code.closest("[hidden]")).toBeNull();
  expect(host.querySelector(card)).toBeNull();
  expect(host.querySelector("video")).toBeNull();
});

test("a streaming reply has no video tiles until it finishes", async () => {
  await render(tableMarkdown, { streaming: true });
  await loadCardFrames();

  expect(host.querySelector(card)).toBeNull();
  expect(host.querySelector(`${cardRow} video`)).toBeNull();
  expect(host.querySelectorAll("td a")).toHaveLength(4);

  await render(tableMarkdown);
  await loadCardFrames();
  expect(host.querySelectorAll(card)).toHaveLength(4);
});

test("rerendering the same reply retains the tile video elements", async () => {
  await render(tableMarkdown);
  await loadCardFrames();
  const original = tileVideos();
  expect(original).toHaveLength(4);

  await render(tableMarkdown);
  await enterViewport();
  const current = tileVideos();
  expect(current).toHaveLength(4);
  expect(current.every((video, index) => video === original[index])).toBe(true);
});

test("outside a chat session a video link stays a plain link", async () => {
  await render(clipLink, { enabled: false });
  expect(host.querySelector("a")?.textContent).toBe("Opening shot");
  expect(host.querySelector("video")).toBeNull();
  expect(host.querySelector(cardRow)).toBeNull();
});

test("images on their own lines sit side by side and open one viewer in order", async () => {
  await render("Both:\n\n![Before](https://example.com/a.png)\n\n![After](https://example.com/b.png)");
  expect(host.querySelectorAll("p[data-openwork-image-row]")).toHaveLength(2);
  await act(async () => { host.querySelectorAll<HTMLElement>("[data-openwork-image-preview]")[1]?.click(); });
  const viewer = document.querySelector("[data-openwork-media-viewer]");
  expect(viewer?.querySelector("img")?.getAttribute("alt")).toBe("After");
  expect(viewer?.textContent).toContain("2 / 2");
});
