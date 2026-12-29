import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";

import { collectChatMediaLinks } from "../src/react-app/domains/session/surface/chat-media/media-links";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { renderMarkdownHtml } = await import("../src/components/markdown/markdown-primitive");

afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister();
});

function collect(text: string) {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdownHtml(text, "chat");
  expect(root.querySelector("video")).toBeNull();
  return collectChatMediaLinks(root).map(({ href, name, kind }) => [kind, href, name]);
}

test("collects linked videos and images in order, from tables and embeds, without touching the text", () => {
  expect(collect("| Clip | Still |\n| --- | --- |\n| [**Opening**](clips/a.mp4) | [Still](stills/a.png) |\n| ![Second](clips/b.webm) | [Notes](notes.md) |")).toEqual([
    ["video", "clips/a.mp4", "a.mp4"], ["image", "stills/a.png", "a.png"], ["video", "clips/b.webm", "b.webm"],
  ]);
});

test("a file that is only named, or already shown in the reply, gets no preview", () => {
  expect(collect("Names: `clip.mp4` and `still.png`.")).toEqual([]);
  expect(collect("![Chart](chart.png)\n\nSaved as [chart.png](chart.png).")).toEqual([]);
});

test("a link to an image on the web is not fetched; a web video keeps its query", () => {
  const video = "https://example.test/final%20cut.mov?download=1#part";
  expect(collect(`[Page](https://example.test/a.png) and [Remote](${video}) and [Bad](ftp://example.test/a.mp4)`)).toEqual([["video", video, "final cut.mov"]]);
});
