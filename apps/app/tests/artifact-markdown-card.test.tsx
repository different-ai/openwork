/** @jsxImportSource react */
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { ArtifactHostProvider, useArtifactFileBytes, type ArtifactHostAdapter } from "../../../packages/artifacts/src/adapter";
import { ArtifactCard } from "../../../packages/artifacts/src/artifact-card";
import type { ArtifactItem } from "../../../packages/artifacts/src/artifact";

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
let createRoot: typeof import("react-dom/client").createRoot;
beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  createRoot = (await import("react-dom/client")).createRoot;
});
afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

const content = new TextEncoder().encode("# Meeting recap\n\nReview the [decisions](./private/decisions.md) before Friday.");
const note: ArtifactItem = { id: "note", name: "private/meeting-notes.md", mediaType: "text/markdown", size: content.length, updatedAt: 1 };

function scopedHost(officeVisualReview: boolean) {
  return {
    officeVisualReview,
    scopeKey: ["workspace", "one"],
    fetchFileBytes: mock(async (_id: string, _options?: { signal?: AbortSignal }) => content),
    fetchFileBlob: async () => new Blob(),
    openApp: async () => ({ html: "", result: null }),
    callAppTool: async () => null,
  } satisfies ArtifactHostAdapter;
}

function Reader({ file }: { file: ArtifactItem }) {
  const bytes = useArtifactFileBytes(file.id, file.updatedAt).data;
  return bytes ? <div data-reader-ready="" /> : null;
}

async function withCard(run: (ui: { root: Root; cache: QueryClient; container: HTMLElement }) => Promise<void>) {
  const hadAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  document.body.append(container);
  const cache = new QueryClient();
  try {
    await run({ root, cache, container });
  } finally {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", hadAct);
  }
}

test("enabled Markdown card shows a title, a short excerpt and Open without paths, then shares the reader's bytes", async () => {
  const adapter = scopedHost(true);
  const openFile = mock((_file: ArtifactItem) => {});
  await withCard(async ({ root, cache, container }) => {
    const render = (opened: boolean) => act(async () => root.render(
      <QueryClientProvider client={cache}>
        <ArtifactHostProvider adapter={adapter} openFile={openFile} openFileId={opened ? note.id : null}>
          <ArtifactCard file={note} />
          {opened && <Reader file={note} />}
        </ArtifactHostProvider>
      </QueryClientProvider>,
    ));
    await render(false);
    await act(async () => { await Bun.sleep(20); });
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Open Meeting recap");
    expect(button.textContent).toContain("Review the decisions before Friday.");
    expect(button.textContent).toEndWith("Open");
    expect(container.innerHTML).not.toContain(".md");
    expect(openFile).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(openFile).toHaveBeenCalledWith(note);
    await render(true);
    expect(container.querySelector("[data-reader-ready]")).not.toBeNull();
    expect(button.dataset.open).toBe("true");
    expect(adapter.fetchFileBytes).toHaveBeenCalledTimes(1);
    expect(adapter.fetchFileBytes.mock.calls[0]?.[0]).toBe(note.id);
    expect(adapter.fetchFileBytes.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

test("does not prefetch with the flag off, for other files or for large notes", async () => {
  const disabled = scopedHost(false);
  const enabled = scopedHost(true);
  await withCard(async ({ root, cache, container }) => {
    const large = { ...note, id: "large", name: "private/large-notes.md", size: 129 * 1024 };
    const text = { ...note, id: "text", name: "note.txt", mediaType: "text/plain" };
    await act(async () => root.render(
      <QueryClientProvider client={cache}>
        <ArtifactHostProvider adapter={disabled}>
          <ArtifactCard file={note} />
        </ArtifactHostProvider>
        <ArtifactHostProvider adapter={enabled}>
          <ArtifactCard file={large} />
          <ArtifactCard file={text} />
        </ArtifactHostProvider>
      </QueryClientProvider>,
    ));
    expect(container.querySelector('[data-artifact-card="note"] [data-artifact-thumbnail]')).not.toBeNull();
    const largeButton = container.querySelector('button[data-artifact-card="large"]');
    expect(largeButton?.getAttribute("aria-label")).toBe("Open Large notes");
    expect(largeButton?.hasAttribute("aria-describedby")).toBe(false);
    expect(container.querySelector('[data-artifact-card="text"] [data-artifact-thumbnail]')).not.toBeNull();
    expect(disabled.fetchFileBytes).not.toHaveBeenCalled();
    expect(enabled.fetchFileBytes).not.toHaveBeenCalled();
  });
});
