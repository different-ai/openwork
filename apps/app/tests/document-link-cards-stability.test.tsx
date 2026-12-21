/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const previousObserver = Reflect.get(globalThis, "IntersectionObserver");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const observers = new Set<ViewportObserver>();

class ViewportObserver {
  private readonly targets = new Set<Element>();
  constructor(private readonly deliver: (entries: { isIntersecting: boolean; target: Element }[]) => void) {
    observers.add(this);
  }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }
  scrollIntoView() {
    if (this.targets.size) this.deliver([...this.targets].map((target) => ({ isIntersecting: true, target })));
  }
}
Reflect.set(globalThis, "IntersectionObserver", ViewportObserver);

const { createOpenworkServerClient } = await import("@/app/lib/openwork-server");
const { OfficeVisualReviewEnabled, OpenTargetProvider } = await import("@/lib/target-provider");
const { MarkdownBlock } = await import("@/components/markdown/markdown");
const { openTargetFromLocalPath } = await import("@/react-app/domains/session/artifacts/resolve-open-target");
type OpenTarget = NonNullable<ReturnType<typeof openTargetFromLocalPath>>;

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  Reflect.set(globalThis, "IntersectionObserver", previousObserver);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function evidence(...paths: string[]): OpenTarget[] {
  return paths.flatMap((path) => {
    const target = openTargetFromLocalPath(path);
    return target ? [target] : [];
  });
}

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
    const content = "# Quarterly review\n\nSales grew across regions.";
    return { path, content, bytes: content.length, updatedAt: 10 };
  });
  const resolveArtifacts = mock<typeof server.resolveArtifacts>(async (_workspace, targets) => ({
    items: targets.map((target) => ({ ...target, exists: true, size: 100 })),
  }));
  const client = { ...server, readWorkspaceFile, resolveArtifacts };
  const onOpenTarget = () => {};
  const render = (text: string, sessionFileEvidence: OpenTarget[], openTargets: OpenTarget[] = []) => act(async () => root.render(
    <OfficeVisualReviewEnabled.Provider value={true}>
      <OpenTargetProvider client={client} workspaceId="work" workspaceRoot="/fixture/workspace" sessionId="chat"
        onOpenTarget={onOpenTarget} openTargets={openTargets} sessionFileEvidence={sessionFileEvidence}>
        <MarkdownBlock finalAssistantReply text={text} />
      </OpenTargetProvider>
    </OfficeVisualReviewEnabled.Provider>,
  ));
  const scrollIntoView = () => act(async () => {
    for (const observer of [...observers]) observer.scrollIntoView();
  });
  const cleanup = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, readWorkspaceFile, resolveArtifacts, render, scrollIntoView, cleanup };
}

test("a finished reply keeps its document card mounted while a later turn streams new session files", async () => withFixture(async (f) => {
  const text = "Done.\n\n[The report](reports/quarterly-review.md)";
  await f.render(text, evidence("reports/quarterly-review.md"));
  await f.scrollIntoView();
  const card = f.container.querySelector("[data-openwork-document-path]");
  expect(card?.textContent).toBe("Quarterly reviewSales grew across regions.Open");

  const removed: Node[] = [];
  const watcher = new MutationObserver((records) => {
    for (const record of records) removed.push(...record.removedNodes);
  });
  watcher.observe(f.container, { childList: true, subtree: true });

  for (const streamed of ["notes/draft-1.txt", "notes/draft-2.txt", "notes/draft-3.txt"]) {
    await f.render(text, evidence("reports/quarterly-review.md", streamed), evidence(streamed));
    expect(f.container.querySelector("[data-openwork-document-path]") === card).toBe(true);
    expect(f.container.querySelector("a[data-openwork-link-href]")).toBeNull();
  }
  await f.scrollIntoView();
  expect(f.container.querySelector("[data-openwork-document-path]") === card).toBe(true);
  expect(f.container.querySelectorAll("[data-openwork-document-path]")).toHaveLength(1);
  watcher.disconnect();
  expect(removed).toHaveLength(0);
  expect(f.resolveArtifacts).toHaveBeenCalledTimes(1);
  expect(f.readWorkspaceFile).toHaveBeenCalledTimes(1);
}));

test("a linked document becomes a card once the session records it, without disturbing the card already shown", async () => withFixture(async (f) => {
  const text = "[The report](reports/quarterly-review.md)\n\n[Meeting notes](finance/notes.md)";
  await f.render(text, evidence("reports/quarterly-review.md"));
  await f.scrollIntoView();
  const card = f.container.querySelector("[data-openwork-document-path='reports/quarterly-review.md']");
  expect(card).not.toBeNull();
  expect(f.container.querySelector("[data-openwork-document-path='finance/notes.md']")).toBeNull();
  expect(f.container.querySelector("a[data-openwork-link-href]")?.textContent).toBe("Meeting notes");

  await f.render(text, evidence("reports/quarterly-review.md", "finance/notes.md"));
  expect(f.container.querySelector("[data-openwork-document-path='reports/quarterly-review.md']") === card).toBe(true);
  await f.scrollIntoView();
  expect(f.container.querySelector("[data-openwork-document-path='reports/quarterly-review.md']") === card).toBe(true);
  expect(f.container.querySelector("[data-openwork-document-path='finance/notes.md']")).not.toBeNull();
  expect(f.container.querySelector("a[data-openwork-link-href]")).toBeNull();
}));
