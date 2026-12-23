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
const { FileListPresentation, OfficeVisualReviewEnabled, OpenTargetProvider } = await import("@/lib/target-provider");
const { MarkdownBlock } = await import("@/components/markdown/markdown");
const { presentFileLists } = await import("@/react-app/domains/session/artifacts/file-list");

const files = "Files:\n\n- [Analysis](reports/analysis.md)\n- [Summary chart](reports/summary.png)\n- [All pictures](reports/pictures)";

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  Reflect.set(globalThis, "IntersectionObserver", previousObserver);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function rendered(children: ReactNode, enabled: boolean, check: (container: HTMLElement) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const server = createOpenworkServerClient({ baseUrl: "http://localhost:4242" });
  const client = {
    ...server,
    resolveArtifacts: mock<typeof server.resolveArtifacts>(async (_workspace, targets) => ({ items: targets.map((target) => ({ ...target, exists: true, size: 40 })) })),
    downloadWorkspaceFile: mock<typeof server.downloadWorkspaceFile>(async () => { throw new Error("Not found"); }),
    readWorkspaceFile: mock<typeof server.readWorkspaceFile>(async (_workspace, path) => ({ path, content: "# Analysis\n\nWhat changed.", bytes: 26, updatedAt: 1 })),
  };
  try {
    await act(async () => root.render(
      <OfficeVisualReviewEnabled.Provider value={enabled}>
        <FileListPresentation.Provider value={enabled ? presentFileLists : null}>
          <OpenTargetProvider client={client} workspaceId="work" workspaceRoot="/fixture" sessionId="chat" onOpenTarget={() => {}}>
            {children}
          </OpenTargetProvider>
        </FileListPresentation.Provider>
      </OfficeVisualReviewEnabled.Provider>,
    ));
    await check(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

test("a list of only file links in a finished reply becomes one file group that keeps the document card", () => rendered(<MarkdownBlock finalAssistantReply text={files} />, true, (container) => {
  const list = container.querySelector("ul");
  expect(list?.hasAttribute("data-openwork-file-list")).toBe(true);
  expect(list?.querySelectorAll(":scope > li")).toHaveLength(3);
  expect(list?.querySelector("[data-openwork-document-path='reports/analysis.md']")?.textContent).toBe("AnalysisWhat changed.Open");
  expect([...list!.querySelectorAll("a[data-openwork-link-href]")].map((link) => link.textContent)).toEqual(["Summary chart", "All pictures"]);
}));

test("lists with prose, the switch off, streaming and ordinary messages keep their bullets", async () => {
  const mixed = "- [Analysis](reports/analysis.md) explains the change\n- [Summary chart](reports/summary.png)";
  const plain = (container: HTMLElement) => expect(container.querySelector("[data-openwork-file-list]")).toBeNull();
  await rendered(<MarkdownBlock finalAssistantReply text={mixed} />, true, plain);
  await rendered(<MarkdownBlock finalAssistantReply text={files} />, false, plain);
  await rendered(<MarkdownBlock streaming finalAssistantReply text={files} />, true, plain);
  await rendered(<MarkdownBlock text={files} />, true, plain);
});

test("image links show a thumbnail that opens the file, and everything is restored on cleanup", async () => {
  const root = document.createElement("div");
  const chip = (href: string, name: string) => `<li><span><a href="#" data-openwork-link-href="${href}">${name}</a><button data-openwork-link-chevron="${href}"></button></span></li>`;
  root.innerHTML = `<ul>${chip("reports/a.png", "Chart")}${chip("reports/notes.txt", "Notes")}${chip("reports/missing.jpg", "Missing")}</ul>`;
  document.body.append(root);
  const before = root.innerHTML;
  const loadImage = mock(async (href: string) => href.includes("missing") ? null : "blob:thumbnail");
  const restore = presentFileLists(root, loadImage);
  await Promise.resolve();
  await Promise.resolve();
  expect(loadImage.mock.calls.map(([href]) => href)).toEqual(["reports/a.png", "reports/missing.jpg"]);
  const tiles = root.querySelectorAll("[data-openwork-file-tile]");
  expect(tiles).toHaveLength(1);
  const thumbnail = tiles[0]?.querySelector<HTMLImageElement>("img[data-openwork-file-thumbnail]");
  expect(thumbnail?.getAttribute("src")).toBe("blob:thumbnail");
  expect(thumbnail?.alt).toBe("");
  let opened = 0;
  tiles[0]?.querySelector("a")?.addEventListener("click", (event) => { event.preventDefault(); opened += 1; });
  thumbnail?.click();
  expect(opened).toBe(1);
  thumbnail?.dispatchEvent(new Event("error"));
  expect(root.querySelector("[data-openwork-file-tile], img")).toBeNull();
  restore();
  expect(root.innerHTML).toBe(before);
  root.remove();
});
