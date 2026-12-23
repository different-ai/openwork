import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ArtifactHostProvider, ArtifactView, type ArtifactHostAdapter } from "@openwork/artifacts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

const markdown = "# Review notes\n\nA **clear** summary.\n\n| Item | Count |\n| --- | --- |\n| Apples | 2 |";
let ownsDom = false;
let root: Root | undefined;
let container: HTMLDivElement;

beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
});

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function preview(officeVisualReview?: boolean, name = "review-notes.md", source = markdown, renderMarkdown?: ArtifactHostAdapter["renderMarkdown"]) {
  const { createRoot } = await import("react-dom/client");
  const adapter: ArtifactHostAdapter = {
    scopeKey: ["markdown-test"],
    fetchFileBytes: async () => new TextEncoder().encode(source),
    fetchFileBlob: async () => { throw new Error("Unexpected blob request"); },
    openApp: async () => { throw new Error("Unexpected app request"); },
    callAppTool: async () => { throw new Error("Unexpected tool call"); },
    officeVisualReview,
    renderMarkdown,
  };
  const queryClient = new QueryClient();
  queryClient.setQueryData(["openwork-artifacts", ...adapter.scopeKey, "bytes", "file", 0], await adapter.fetchFileBytes("file"));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(
    <QueryClientProvider client={queryClient}>
      <ArtifactHostProvider adapter={adapter}>
        <ArtifactView file={{ id: "file", name, mediaType: "text/plain", size: source.length }} onClose={() => {}} />
      </ArtifactHostProvider>
    </QueryClientProvider>,
  ));
  return container;
}

test("the opted-in Markdown reader copies only the visible document and reports the outcome", async () => {
  const surface = await preview(true);
  const body = surface.querySelector<HTMLElement>(".oa-markdown-content")!;
  const copy = surface.querySelector<HTMLButtonElement>(".oa-markdown-copy")!;
  expect(copy.textContent).toBe("Copy text");
  expect(body.querySelector("table th")?.textContent).toBe("Item");
  expect(body.querySelector("table td")?.textContent).toBe("Apples");

  const written: string[] = [];
  const clipboard = navigator.clipboard;
  const original = Object.getOwnPropertyDescriptor(clipboard, "writeText");
  Object.defineProperty(clipboard, "writeText", { configurable: true, value: async (text: string) => { written.push(text); } });
  try {
    await act(async () => copy.click());
    expect(written).toEqual([body.innerText]);
    expect(written[0]).toContain("A clear summary.");
    expect(written[0]).toContain("Apples");
    expect(written[0]).not.toMatch(/# Review notes|\*\*clear\*\*|Copy text/);
    expect(surface.querySelector('[role="status"]')?.textContent).toBe("Text copied");

    Object.defineProperty(clipboard, "writeText", { configurable: true, value: async () => { throw new Error("Denied"); } });
    await act(async () => copy.click());
    expect(surface.querySelector('[role="status"]')?.textContent).toContain("Couldn't copy text");
  } finally {
    if (original) Object.defineProperty(clipboard, "writeText", original);
    else Reflect.deleteProperty(clipboard, "writeText");
  }
});

for (const flag of [false, undefined]) {
  test(`flag=${flag} keeps the host Markdown preview unchanged`, async () => {
    const surface = await preview(flag, "review-notes.md", markdown, () => <p>Host-rendered Markdown</p>);
    expect(surface.textContent).toContain("Host-rendered Markdown");
    expect(surface.querySelector(".oa-markdown-document")).toBeNull();
  });
}

test("the review flag leaves non-Markdown files on their existing reader", async () => {
  const surface = await preview(true, "review-notes.txt");
  expect(surface.querySelector("pre")?.textContent).toBe(markdown);
  expect(surface.querySelector(".oa-markdown-document")).toBeNull();
});

test("an empty Markdown document has no copy action", async () => {
  const surface = await preview(true, "empty.md", "\n \n");
  expect(surface.textContent).toContain("This document is empty.");
  expect(surface.querySelector(".oa-markdown-copy")).toBeNull();
});
