/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, mock, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const previousObserver = Reflect.get(globalThis, "IntersectionObserver");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
// Happy DOM does not deliver intersection entries.
Reflect.set(globalThis, "IntersectionObserver", undefined);

const { createOpenworkServerClient } = await import("@/app/lib/openwork-server");
const { OfficeVisualReviewEnabled, OpenTargetProvider } = await import("@/lib/target-provider");
const { MarkdownBlock } = await import("@/components/markdown/markdown");
const { UntrustedMarkdown } = await import("@/components/markdown/untrusted-markdown");

const path = "reports/quarterly-review.md";
const workspaceRoot = "/fixture/workspace";
const marker = `[data-openwork-document-path="${path}"]`;

async function withFixture(run: (fixture: ReturnType<typeof fixture>) => Promise<void>) {
  const value = fixture();
  try {
    await run(value);
  } finally {
    await value.cleanup();
  }
}

function fixture() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const server = createOpenworkServerClient({ baseUrl: "http://localhost:4242" });
  const readWorkspaceFile = mock<typeof server.readWorkspaceFile>(async (_workspace, path) => {
    if (path === "missing.md") throw new Error("Not found");
    const content = path === "reports/no_heading.md" ? "Body without a heading." : "# **Quarterly** review\n\nSales grew across regions.";
    return { path, content, bytes: content.length, updatedAt: 10 };
  });
  const resolveArtifacts = mock<typeof server.resolveArtifacts>(async (_workspace, targets) => ({ items: targets.map((target) => ({
    ...target, exists: target.value !== "reports/missing.md", size: target.value === "reports/large.md" ? 200_000 : 100,
  })) }));
  const client = { ...server, readWorkspaceFile, resolveArtifacts };
  const onOpenTarget = mock(() => {});
  const render = (children: ReactNode, enabled = true) => act(async () => root.render(
    <OfficeVisualReviewEnabled.Provider value={enabled}>
      <OpenTargetProvider client={client} workspaceId="work" workspaceRoot={workspaceRoot} sessionId="chat" onOpenTarget={onOpenTarget}>
        {children}
      </OpenTargetProvider>
    </OfficeVisualReviewEnabled.Provider>,
  ));
  const cleanup = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, readWorkspaceFile, resolveArtifacts, onOpenTarget, render, cleanup };
}

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  Reflect.set(globalThis, "IntersectionObserver", previousObserver);
  if (ownedDom) await GlobalRegistrator.unregister();
});

test("final assistant document links use a real heading and excerpt, and Open uses the scoped preview action", async () => withFixture(async (f) => {
  const text = `[Download](${path})\n\n[The report](./${path})`;
  await f.render(<MarkdownBlock finalAssistantReply text={text} />);
  const cards = f.container.querySelectorAll(marker);
  expect(cards).toHaveLength(2);
  expect(cards[0]?.textContent).toBe("Quarterly reviewSales grew across regions.Open");
  expect(f.container.textContent).not.toContain(path);
  expect(f.resolveArtifacts).toHaveBeenCalledTimes(1);
  expect(f.resolveArtifacts).toHaveBeenCalledWith("work", [expect.objectContaining({ value: path, fileScope: "workspace" })], { search: false });
  expect(f.readWorkspaceFile).toHaveBeenCalledTimes(1);
  expect(f.readWorkspaceFile).toHaveBeenCalledWith("work", path, { fileScope: "workspace" });
  const open = cards[0]?.querySelector<HTMLButtonElement>("button");
  expect(open?.getAttribute("aria-label")).toBe("Open Quarterly review");
  await act(async () => open?.click());
  expect(f.onOpenTarget).toHaveBeenCalledWith(expect.objectContaining({ value: path, preview: "markdown", fileScope: "workspace" }), { intent: "preview" });
  await f.render(<MarkdownBlock finalAssistantReply text={text} />, false);
  expect(f.container.querySelector(marker)).toBeNull();
  expect(f.container.querySelector("a[data-openwork-link-href]")?.textContent).toBe("Download");
  expect(f.readWorkspaceFile).toHaveBeenCalledTimes(1);
}));

test("documents use a clean filename fallback, leaving code, bare paths, outside paths and missing files as-is", async () => withFixture(async (f) => {
  const source = "[Note](reports/no_heading.md) [Source](src/index.ts) `inline.md` explicit.md [Outside](file:///outside/doc.md) [Missing](reports/missing.md) [Large](reports/large.md)";
  await f.render(<MarkdownBlock finalAssistantReply text={source} />);
  expect(f.container.querySelector("[data-openwork-document-path='reports/no_heading.md']")?.textContent).toContain("No heading");
  expect(f.container.querySelectorAll("[data-openwork-document-path]")).toHaveLength(2);
  expect(f.container.textContent).toContain("Source inline.md explicit.md Outside Missing");
  expect(f.readWorkspaceFile.mock.calls.map(([, path]) => path)).toEqual(["reports/no_heading.md"]);
}));

test("source documentation, hidden files, traversal, code labels, and external URLs never trigger metadata requests", async () => withFixture(async (f) => {
  const source = "[File](reports/README.md) [Reference](reports/docs/fixture.md) [Hidden](reports/%2esecret.md) [Parent](reports/%2e%2e/fixture.md) [`linked-code.md`](reports/linked-code.md) [Another file](finance/notes.md) [Example](https://example.test/fixture.md)";
  await f.render(<MarkdownBlock finalAssistantReply text={source} />);
  expect(f.container.querySelectorAll("[data-openwork-document-path]")).toHaveLength(0);
  expect(f.readWorkspaceFile).not.toHaveBeenCalled();
  expect(f.resolveArtifacts).not.toHaveBeenCalled();
}));

test("large link lists do not trigger a burst of document metadata requests", async () => withFixture(async (f) => {
  const text = [1, 2, 3, 4].map((i) => `[Report ${i}](reports/report-${i}.md)`).join("\n\n");
  await f.render(<MarkdownBlock finalAssistantReply text={text} />);
  expect(f.container.querySelectorAll("a[data-openwork-link-href]")).toHaveLength(4);
  expect(f.resolveArtifacts).not.toHaveBeenCalled();
  expect(f.readWorkspaceFile).not.toHaveBeenCalled();
}));

test("feature off, streaming text, other Markdown and untrusted output perform no document reads", async () => withFixture(async (f) => {
  const text = `[Download](${path})`;
  await f.render(<MarkdownBlock finalAssistantReply text={text} />, false);
  expect(f.container.querySelector(marker)).toBeNull();
  expect(f.container.textContent).toBe("Download");
  await f.render(<MarkdownBlock streaming finalAssistantReply text={text} />);
  expect(f.container.querySelector(marker)).toBeNull();
  await f.render(<MarkdownBlock text={text} />);
  expect(f.container.querySelector(marker)).toBeNull();
  await f.render(<UntrustedMarkdown><MarkdownBlock finalAssistantReply text={text} /></UntrustedMarkdown>);
  expect(f.container.querySelector(marker)).toBeNull();
  expect(f.readWorkspaceFile).not.toHaveBeenCalled();
}));
