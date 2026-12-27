import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileUIPart } from "ai";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { createFileActionController } from "../src/react-app/domains/session/artifacts/file-actions/run-file-action";
import { openTargetFromWorkspaceFile, openTargetFromUrl, type OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { ActionContextMenu } = await import("../src/components/ui/action-context-menu");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { FileMessage } = await import("../src/components/chat/message-list");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { MarkdownBlock } = await import("../src/components/markdown/markdown");
const { OpenTargetProvider, OfficeVisualReviewEnabled } = await import("../src/lib/target-provider");
const { ArtifactSpreadsheetEditor } = await import("../src/react-app/domains/session/artifacts/artifact-spreadsheet-editor");
const { serializeSpreadsheet } = await import("../src/react-app/domains/session/artifacts/artifact-spreadsheet-model");
const den = await import("../src/app/lib/den");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { ArtifactPanel } = await import("../src/react-app/domains/session/artifacts/artifact-panel");
const { WorkspaceFileTree } = await import("../src/react-app/domains/session/artifacts/workspace-file-tree");
const { PanelEmpty } = await import("../src/react-app/domains/session/panel/panel-empty");
const { SidePanel } = await import("../src/react-app/domains/session/panel/side-panel");
const { usePanelTabStore } = await import("../src/react-app/domains/session/panel/panel-tab-store");

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Fixture element or value is missing");
  return value;
}

const workspaceRoot = "/fixture/workspace";
const path = "report.txt";
const file = { ...required(openTargetFromWorkspaceFile(path)), fileScope: "workspace" } as const;
const fileUrl = `file://${workspaceRoot}/${path}`;
const url = required(openTargetFromUrl("https://example.test/report"));
let container: HTMLDivElement;
let root: Root;
let queries: QueryClient;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queries.clear();
  container.remove();
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function fixture({ local = false, native = false } = {}) {
  const server = createOpenworkServerClient({ baseUrl: local ? "http://localhost:4123" : "https://worker.example.test" });
  const client = {
    ...server,
    listWorkspaceFiles: mock<typeof server.listWorkspaceFiles>(async () => ({
      items: [{ kind: "file", path, mtimeMs: 10, size: 5, revision: "one" }], total: 1, truncated: false,
    })),
    readWorkspaceFile: mock<typeof server.readWorkspaceFile>(async (_workspace, path) => ({ path, content: "hello", bytes: 5, updatedAt: 10 })),
    downloadWorkspaceFile: mock<typeof server.downloadWorkspaceFile>(async (_workspace, path) => ({
      data: new Uint8Array([0, 255, 42]).buffer, contentType: "application/octet-stream", filename: path,
    })),
    resolveArtifacts: mock<typeof server.resolveArtifacts>(async (_workspace, targets) => ({ items: targets.map(target => ({
      ...file, value: target.value, fileScope: target.fileScope ?? "workspace", resolvedPath: `${workspaceRoot}/${target.value}`,
    })) })),
  };
  const copyText = mock(async (_text: string) => {});
  const onError = mock((_error: { title: string }) => {});
  const onPreview = mock(() => {});
  const showContextMenu = mock(async () => null);
  const controller = createFileActionController({ runtimeKey: server.baseUrl, desktop: local, os: "macos", client,
    workspaceId: "work", workspaceRoot, sessionId: "chat", copyText, onPreview, onError,
    sessionTargets: [{ ...file, fileScope: "conversation", resolvedPath: "/fixture/chat/report.txt" }],
  });
  const loadCompatibleApps = mock(async (_path: string) => [{ name: "Fixture Editor", appPath: "/fixture/Editor.app", icon: null }]);
  const platform = { ...createDefaultPlatform(), showContextMenu: native ? showContextMenu : undefined };
  const render = async (children: ReactNode, withQueries = true) => act(async () => {
    const view = <PlatformProvider value={platform}><TooltipProvider>{children}</TooltipProvider></PlatformProvider>;
    root.render(withQueries ? <QueryClientProvider client={queries}>{view}</QueryClientProvider> : view);
  });
  return { client, controller: { ...controller, loadCompatibleApps }, copyText, onError, onPreview, showContextMenu, loadCompatibleApps, render };
}

async function dispatch(target: EventTarget, event: Event) {
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

const click = (target: EventTarget) => dispatch(target, new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
const rightClick = (target: EventTarget) => dispatch(target, new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, button: 2, clientX: 16, clientY: 24 }));
const press = (target: EventTarget, key: string, shiftKey = false) => dispatch(target, new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, key, shiftKey }));
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
async function eventually(check: () => void) {
  for (let attempt = 0; ; attempt += 1) {
    try { check(); return; }
    catch (error) { if (attempt === 100) throw error; }
    await settle();
  }
}

function menuItems() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function item(label: string) {
  return required(menuItems().find(node => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label));
}

function labels() {
  return menuItems().map(node => node.getAttribute("aria-label") ?? node.textContent?.trim());
}

function button(label: string, within: ParentNode = document) {
  return required(Array.from(within.querySelectorAll<HTMLButtonElement>("button"))
    .find(node => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label));
}

function query<T extends Element = HTMLElement>(selector: string, within: ParentNode = document) {
  return required(within.querySelector<T>(selector));
}

test("Markdown chip context and chevron keep the legacy popover when disabled, and the shared menu needs no query provider until Open with is expanded", async () => {
  const f = fixture({ local: true });
  const markdown = (flag: boolean) => <OpenTargetProvider unifiedFileActionsEnabled={flag} workspaceRoot={workspaceRoot}
    fileActionController={f.controller} openTargets={[file]} onOpenTarget={() => {}}>
    <MarkdownBlock text="[Report](report.txt) and `report.txt`" />
  </OpenTargetProvider>;
  await f.render(markdown(false), false);
  await rightClick(query("[data-openwork-link-href]"));
  expect(labels()).toEqual([]);
  await click(button("Open in panel"));
  await f.render(markdown(true), false);
  const trigger = button(`File actions for ${path}`);
  const openers = [() => click(trigger), () => rightClick(query("[data-openwork-link-href]")), () => press(query("[data-openwork-inline-code-path]"), "F10", true)];
  for (const open of openers) {
    await open();
    expect(labels()).toContain("Open with");
    await click(item("Copy path"));
    await eventually(() => expect(labels()).toEqual([]));
  }
  expect(f.loadCompatibleApps).not.toHaveBeenCalled();
  await f.render(markdown(true));
  await click(button(`File actions for ${path}`));
  await press(item("Open with"), "ArrowRight");
  await eventually(() => expect(labels()).toContain("Fixture Editor"));
  expect(f.loadCompatibleApps).toHaveBeenCalledWith(`${workspaceRoot}/${path}`);
});

test("Office review is gated independently of unified file actions and falls back on unreadable files", async () => {
  const f = fixture();
  const used = spyOn(den, "markFeatureUsed").mockImplementation(() => {});
  try {
    for (const extension of ["pptx", "POTX", "docx", "xlsx"]) {
      const target = required(openTargetFromWorkspaceFile(`reports/Notes.${extension}`));
      const panel = (enabled: boolean) => <OfficeVisualReviewEnabled.Provider value={enabled}>
        <ArtifactPanel client={f.client} workspaceId="work" workspaceRoot={workspaceRoot} sessionId="chat" onClose={() => {}}
          tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />
      </OfficeVisualReviewEnabled.Provider>;
      used.mockClear();
      await f.render(panel(false));
      await eventually(() => expect(f.client.downloadWorkspaceFile).toHaveBeenCalledWith("work", target.value, expect.anything()));
      await settle();
      expect(container.querySelector(".oa-office")).toBeNull();
      expect(used).not.toHaveBeenCalled();
      await f.render(panel(true));
      await eventually(() => expect(query(".oa-office").getAttribute("aria-label")).toBe(target.name));
      await eventually(() => expect(container.textContent).toContain("Visual preview unavailable"));
      expect(used).toHaveBeenCalledWith("officeVisualReview");
    }
  } finally {
    used.mockRestore();
  }
});

test("switching between the saved workbook preview and editor retains unsaved cells and dirty state", async () => {
  const f = fixture();
  const content = await serializeSpreadsheet("report.xlsx", [["Original"]]);
  const save = mock(async () => {});
  const state = mock(() => {});
  const render = (preview: boolean) => f.render(<ArtifactSpreadsheetEditor name="report.xlsx" content={content} onSave={save}
    onSaveStateChange={state} renderPreview={editor => preview ? <span>Saved preview</span> : editor} />);
  await render(true);
  expect(container.querySelector("input")).toBeNull();
  await render(false);
  await eventually(() => expect(query<HTMLInputElement>("input").value).toBe("Original"));
  await click(button("Row"));
  expect(container.querySelectorAll("input")).toHaveLength(2);
  await render(true);
  expect(container.querySelector("input")).toBeNull();
  expect(state).toHaveBeenLastCalledWith({ editor: "spreadsheet", status: "dirty" });
  await render(false);
  expect(container.querySelectorAll("input")).toHaveLength(2);
  expect(query<HTMLInputElement>("input").value).toBe("Original");
  expect(button("Save").disabled).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

test("the viewer header retains legacy actions off and shares file and URL actions on", async () => {
  const f = fixture();
  const panel = (target: typeof url, flag: boolean) => <ArtifactPanel client={f.client} workspaceId="work" workspaceRoot={workspaceRoot} sessionId="chat" onClose={() => {}}
    tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }}
    fileActionController={f.controller} unifiedFileActionsEnabled={flag} />;
  for (const [target, old, current] of [[file, ["Download"], ["Download", "Copy path"]], [url, ["Open externally"], ["Open in browser", "Copy link"]]] as const) {
    await f.render(panel(target, false));
    await click(button("Artifact actions"));
    expect(labels()).toEqual([...old]);
    await press(item(old[0]), "Escape");
    await f.render(panel(target, true));
    await click(button(`File actions for ${target.name}`));
    expect(labels()).toEqual([...current]);
    await press(item(current[0]), "Escape");
  }
});

test("a read-only viewer shows files without Edit, editors, Save or any write, and hides the file list only when it cannot be listed", async () => {
  const f = fixture();
  const writeWorkspaceFile = mock<typeof f.client.writeWorkspaceFile>(async (_workspace, payload) => ({ ok: true, path: payload.path, bytes: 5, updatedAt: 11 }));
  const writeWorkspaceBinaryFile = mock<typeof f.client.writeWorkspaceBinaryFile>(async (_workspace, payload) => ({ ok: true, path: payload.path, bytes: 5, updatedAt: 11 }));
  const client = { ...f.client, writeWorkspaceFile, writeWorkspaceBinaryFile };
  const { listWorkspaceFiles, ...unlisted } = client;
  const names = () => Array.from(container.querySelectorAll("button")).map(node => node.getAttribute("aria-label") ?? node.textContent?.trim());
  const panel = (target: OpenTarget, readOnly: boolean, service: typeof unlisted = client) => <ArtifactPanel key={`${target.id}:${readOnly}`} readOnly={readOnly} client={service}
    workspaceId="work" workspaceRoot={workspaceRoot} sessionId="chat" onClose={() => {}} tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />;
  const notes = required(openTargetFromWorkspaceFile("notes.md"));
  const sheet = required(openTargetFromWorkspaceFile("table.csv"));

  await f.render(panel(notes, false));
  await eventually(() => expect(names()).toEqual(["Show workspace files", "Edit", "Artifact actions", "Close artifact"]));
  await f.render(panel(notes, true));
  await eventually(() => expect(container.querySelector(".markdown-content")?.textContent).toContain("hello"));
  expect(names()).toEqual(["Show workspace files", "Preview", "Code", "Reload file", "Artifact actions", "Close artifact"]);
  await f.render(panel(notes, true, unlisted));
  await eventually(() => expect(container.querySelector(".markdown-content")?.textContent).toContain("hello"));
  expect(names()).toEqual(["Preview", "Code", "Reload file", "Artifact actions", "Close artifact"]);

  await f.render(panel(file, false));
  await eventually(() => expect(container.textContent).toContain("Saved"));
  expect(container.querySelector("pre")).toBeNull();
  await f.render(panel(file, true));
  await eventually(() => expect(container.querySelector("pre")?.textContent).toBe("hello"));
  expect(container.textContent).not.toContain("Saved");

  await f.render(panel(sheet, false));
  await eventually(() => expect(query<HTMLInputElement>("td input", container).value).toBe("hello"));
  expect(names()).toContain("Save");
  expect(query<HTMLInputElement>("td input", container).readOnly).toBe(false);
  await f.render(panel(sheet, true));
  await eventually(() => expect(query<HTMLInputElement>("td input", container).value).toBe("hello"));
  expect(query<HTMLInputElement>("td input", container).readOnly).toBe(true);
  expect(names()).toEqual(["Show workspace files", "Reload file", "Artifact actions", "Close artifact"]);

  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
  expect(listWorkspaceFiles).not.toHaveBeenCalled();
  expect(writeWorkspaceFile).not.toHaveBeenCalled();
  expect(writeWorkspaceBinaryFile).not.toHaveBeenCalled();
});

test("only a read-only viewer offers the Preview and Code switch and Reload file, and an editable one keeps Edit as the way to the source", async () => {
  const f = fixture();
  const disk = { content: "<h1>First</h1>" };
  const readWorkspaceFile = mock<typeof f.client.readWorkspaceFile>(async (_workspace, path) => ({ path, content: disk.content, bytes: disk.content.length, updatedAt: 10 }));
  const client = { ...f.client, readWorkspaceFile };
  const names = () => Array.from(container.querySelectorAll("button")).map(node => node.getAttribute("aria-label") ?? node.textContent?.trim());
  const source = () => container.querySelector("diffs-container")?.shadowRoot?.textContent ?? "";
  const panel = (target: OpenTarget, readOnly: boolean) => <ArtifactPanel key={`${target.id}:${readOnly}`} readOnly={readOnly} client={client}
    workspaceId="work" workspaceRoot={workspaceRoot} sessionId="chat" onClose={() => {}} tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />;
  for (const target of [required(openTargetFromWorkspaceFile("site/index.html")), required(openTargetFromWorkspaceFile("notes.md"))]) {
    await f.render(panel(target, false));
    await eventually(() => expect(names()).toEqual(["Show workspace files", "Edit", "Artifact actions", "Close artifact"]));
    expect(container.querySelector('[data-testid^="file-view-"]')).toBeNull();
  }
  const page = required(openTargetFromWorkspaceFile("site/index.html"));
  readWorkspaceFile.mockClear();
  await f.render(panel(page, true));
  await eventually(() => expect(query("iframe", container).getAttribute("srcdoc")).toBe("<h1>First</h1>"));
  expect(names()).toEqual(["Show workspace files", "Preview", "Code", "Reload file", "Artifact actions", "Close artifact"]);
  expect(readWorkspaceFile).toHaveBeenCalledTimes(1);
  await click(query('[data-testid="file-view-code"]', container));
  await eventually(() => expect(source()).toContain("<h1>First</h1>"));
  expect(container.querySelector("iframe")).toBeNull();
  disk.content = "<h1>Second</h1>";
  await click(button("Reload file", container));
  await eventually(() => expect(source()).toContain("<h1>Second</h1>"));
  expect(readWorkspaceFile).toHaveBeenCalledTimes(2);
  await click(query('[data-testid="file-view-preview"]', container));
  await eventually(() => expect(query("iframe", container).getAttribute("srcdoc")).toBe("<h1>Second</h1>"));
});

test("compact file and URL rows keep their primary actions and have sibling overflow buttons only with the flag on", async () => {
  const f = fixture();
  const onOpenFile = mock(() => {});
  const panel = (flag: boolean) => <PanelEmpty view="files" compact files={[url, file]} onOpenFiles={() => {}}
    onOpenFile={onOpenFile} onShowChooser={() => {}} fileActionController={flag ? f.controller : undefined} />;
  await f.render(panel(false), false);
  expect(container.querySelectorAll("section button")).toHaveLength(2);
  await click(query("section button"));
  expect(onOpenFile).toHaveBeenCalledWith(url);
  await f.render(panel(true), false);
  expect(container.querySelectorAll("section button")).toHaveLength(4);
  expect(container.querySelector("button button")).toBeNull();
  const urlActions = button(`File actions for ${url.name}`);
  const urlPrimary = required(urlActions.previousElementSibling);
  const filePrimary = required(button(`File actions for ${path}`).previousElementSibling);
  expect(urlPrimary.tagName).toBe("BUTTON");
  expect((await rightClick(urlPrimary)).defaultPrevented).toBe(true);
  await click(item("Copy link"));
  expect(f.copyText).toHaveBeenCalledWith(url.value);
  expect((await press(filePrimary, "F10", true)).defaultPrevented).toBe(true);
  await click(item("Copy path"));
  expect(f.copyText).toHaveBeenCalledWith(path);
  await click(urlActions);
  expect(labels()).toEqual(["Open in browser", "Copy link"]);
});

function filePart(filename: string, url: string, mediaType: string): FileUIPart {
  return { type: "file", filename, url, mediaType };
}

const inlineImage = "data:image/png;base64,iVBORw0KGgo=";
const inboxPath = ".opencode/openwork/inbox/chat-attachments/chat/one-report.txt";
const attachmentCases = [
  { part: filePart("User image", inlineImage, "image/png"), tone: "user", selector: 'button[aria-label="Expand User image"]', action: "Download", overflow: true },
  { part: filePart("Assistant image", inlineImage, "image/png"), tone: "assistant", selector: 'button[aria-label="Expand Assistant image"]', action: "Download", overflow: false },
  { part: filePart(path, fileUrl, "text/plain"), tone: "user", selector: `button[title="Open ${path} in Artifacts"]`, action: "Copy path", overflow: false },
  { part: filePart(path, `file:///remote/root/${inboxPath}`, "text/plain"), tone: "user", selector: "[data-attachment-chip] button", action: "Download", overflow: true },
] as const;

function message(file: FileUIPart, tone: "user" | "assistant", f: ReturnType<typeof fixture>, flag: boolean) {
  return <MessageListProvider workspaceId="work" sessionId="chat" showThinking={false} developerMode={false}
    displaySuggestions={false} providerConnectedCount={0} dispatchAction={() => {}} setPrompt={() => {}}
    onRevertToUserMessage={() => {}} onEditUserMessage={() => {}}
    onMcpReconnect={async () => { throw new Error("No connector fixture"); }} onMcpReopenAuthorization={async () => {}}
    unifiedFileActionsEnabled={flag} fileActionController={f.controller}>
    <ActionContextMenu actions={[{ type: "item", id: "message", label: "Message action", onSelect: () => {} }]}>
      <FileMessage part={file} tone={tone} />
    </ActionContextMenu>
  </MessageListProvider>;
}

for (const { part, tone, selector, action, overflow } of attachmentCases) {
  test(`${tone} attachment ${part.filename} owns its pointer and keyboard actions only with the flag enabled`, async () => {
    const f = fixture({ native: true });
    await f.render(message(part, tone, f, false), false);
    expect(container.querySelector(`[aria-label="File actions for ${part.filename}"]`)).toBeNull();
    await rightClick(query(selector));
    expect(f.showContextMenu).toHaveBeenCalledTimes(1);
    await f.render(message(part, tone, f, true), false);
    expect(Boolean(container.querySelector(`[aria-label="File actions for ${part.filename}"]`))).toBe(overflow);
    for (const open of [() => rightClick(query(selector)), () => press(query(selector), "F10", true), () => press(query(selector), "ContextMenu")]) {
      expect((await open()).defaultPrevented).toBe(true);
      expect(labels()).toContain(action);
      expect(f.showContextMenu).toHaveBeenCalledTimes(1);
      await press(item(action), "Escape");
      await eventually(() => expect(labels()).toEqual([]));
    }
    if (tone === "assistant") {
      await click(query(selector));
      expect(query('[role="dialog"]').textContent).toContain("Assistant image");
      await click(button("File actions for Assistant image"));
      expect(labels()).toEqual(["Download"]);
      const anchorClick = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      try {
        await click(item("Download"));
        expect(anchorClick).toHaveBeenCalledTimes(1);
        expect(query('[role="dialog"]').textContent).toContain("Assistant image");
      } finally {
        anchorClick.mockRestore();
      }
    }
    if (part.filename === "User image") {
      await click(button("File actions for User image"));
      expect(labels()).toEqual(["Download"]);
    }
  });
}

test("unnamed attachments keep the data and URL titles in both flag states", async () => {
  const f = fixture();
  const unnamedImage: FileUIPart = { type: "file", mediaType: "image/png", url: inlineImage };
  const unnamedLink: FileUIPart = { type: "file", mediaType: "application/octet-stream", url: "https://example.test/download" };
  for (const enabled of [false, true]) {
    await f.render(<>{message(unnamedImage, "user", f, enabled)}{message(unnamedLink, "user", f, enabled)}</>, false);
    expect(button("Expand Attached file").title).toBe("Attached file");
    expect(query("[data-attachment-chip]").textContent).toContain(unnamedLink.url);
    if (enabled) {
      await click(button("File actions for Attached file"));
      await click(item("Download"));
      await click(button(`File actions for ${unnamedLink.url}`));
      expect(labels()).toEqual(["Open in browser", "Copy link"]);
    }
  }
});

test("a local file mention gets native actions only after the owning workspace verifies it", async () => {
  const f = fixture({ local: true });
  await f.render(message(filePart(path, fileUrl, "text/plain"), "user", f, true), false);
  expect(f.client.resolveArtifacts).not.toHaveBeenCalled();
  await rightClick(query(`button[title="Open ${path} in Artifacts"]`));
  await eventually(() => expect(labels()).toEqual(["Open in panel", "Open in default app", "Open with", "Reveal in Finder", "Save a copy…", "Copy path"]));
  expect(f.client.resolveArtifacts).toHaveBeenCalledTimes(1);
  expect(f.loadCompatibleApps).not.toHaveBeenCalled();
});

test("inbox Download uses remote workspace bytes and a revoked blob reports that it is unavailable", async () => {
  const f = fixture();
  const anchorClick = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    await f.render(message(filePart(path, `file:///remote/root/${inboxPath}`, "text/plain"), "user", f, true), false);
    await click(button(`File actions for ${path}`));
    await click(item("Download"));
    await eventually(() => expect(anchorClick).toHaveBeenCalledTimes(1));
    expect(f.client.resolveArtifacts.mock.calls[0]?.[1][0]).toMatchObject({ value: inboxPath, fileScope: "workspace" });
    expect(f.client.downloadWorkspaceFile).toHaveBeenCalledWith("work", inboxPath, { fileScope: "workspace", sessionId: "chat" });
    const revoked = URL.createObjectURL(new Blob(["lost"]));
    URL.revokeObjectURL(revoked);
    await f.render(message(filePart("Lost attachment", revoked, "text/plain"), "user", f, true), false);
    await click(button("File actions for Lost attachment"));
    await click(item("Download"));
    await eventually(() => expect(f.onError).toHaveBeenCalledWith({ title: "This attachment is no longer available in this session." }));
    expect(anchorClick).toHaveBeenCalledTimes(1);
  } finally {
    anchorClick.mockRestore();
  }
});

test("the viewer and the Working folder host both wire their catalog menu behind the flag", async () => {
  const f = fixture();
  const onOpen = mock<(target: OpenTarget) => void>(() => {});
  const conversationFile = { ...file, fileScope: "conversation", id: `file:conversation:${path}`, resolvedPath: `/fixture/chat/${path}` } as const;
  const conversationTab = { id: conversationFile.id, type: "artifact", label: path, preview: "text", target: conversationFile } as const;
  for (const flag of [false, true]) {
    await act(async () => usePanelTabStore.getState().openTab("viewer", conversationTab));
    await f.render(<ArtifactPanel client={f.client} workspaceId="work" workspaceRoot={workspaceRoot} sessionId="viewer" onClose={() => {}}
      tab={conversationTab} fileActionController={f.controller} unifiedFileActionsEnabled={flag} />);
    await click(button("Show workspace files"));
    const viewerRow = () => query(`[data-item-path="${path}"]`, required(container.querySelector("file-tree-container")?.shadowRoot));
    await eventually(() => expect(viewerRow()).toBeTruthy());
    if (flag) await eventually(() => expect(viewerRow().getAttribute("aria-selected")).toBe("false"));
    await rightClick(viewerRow());
    await eventually(() => expect(labels()).toEqual(flag ? ["Open in panel", "Download", "Copy path"] : ["Download"]));
    await click(item("Download"));
    await eventually(() => expect(f.client.downloadWorkspaceFile).toHaveBeenLastCalledWith("work", path,
      flag ? { fileScope: "workspace", sessionId: "chat" } : { fileScope: "conversation", sessionId: "viewer" }));
    if (flag) {
      await eventually(() => expect(viewerRow().getAttribute("aria-selected")).toBe("false"));
      await click(viewerRow());
      const panel = usePanelTabStore.getState().sessions.viewer;
      const opened = panel?.tabs.find(tab => tab.id === panel.activeTabId);
      expect(opened).toMatchObject({ type: "artifact", target: { value: path, fileScope: "workspace" } });
    }
    await f.render(<SidePanel sessionId="working-folder" client={f.client} workspaceId="work" workspaceRoot={workspaceRoot}
      onClose={() => {}} onOpenFiles={() => {}} onShowEmptyChooser={() => {}} emptyView="files" compactChrome
      onOpenFile={onOpen} fileActionController={f.controller} unifiedFileActionsEnabled={flag} />);
    const folderRow = () => query(`[data-item-path="${path}"]`, required(container.querySelector("file-tree-container")?.shadowRoot));
    await eventually(() => expect(folderRow()).toBeTruthy());
    expect(container.textContent).toContain("Working folder");
    await rightClick(folderRow());
    await eventually(() => expect(labels()).toEqual(flag ? ["Open in panel", "Download", "Copy path"] : []));
    await press(flag ? item("Copy path") : folderRow(), "Escape");
    await click(folderRow());
    await eventually(() => expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ value: path })));
    expect(onOpen.mock.calls.at(-1)?.[0]?.fileScope).toBe(flag ? "workspace" : undefined);
  }
});

test("the file tree says when a large folder is only partly listed", async () => {
  const f = fixture();
  const tree = () => <WorkspaceFileTree client={f.client} workspaceId="work" workspaceName="Fixture" selectedPath="" onOpenFile={() => {}} />;
  await f.render(tree());
  await eventually(() => expect(container.querySelector("file-tree-container")).toBeTruthy());
  expect(container.textContent).not.toContain("too many files");
  f.client.listWorkspaceFiles.mockResolvedValueOnce({
    items: [{ kind: "file", path, mtimeMs: 10, size: 5, revision: "one" }], total: 12_500, truncated: true,
  });
  await click(query('[aria-label="Refresh workspace files"]', container));
  await eventually(() => expect(container.textContent).toContain("This folder has too many files to list. Showing 1 of 12,500."));
});

test("tree menu ignores opening scroll and releases its capturing listener on every exit", async () => {
  const f = fixture();
  const tree = (workspaceId = "work", selectedPath = "") => <WorkspaceFileTree client={f.client} workspaceId={workspaceId}
    workspaceName="Fixture" selectedPath={selectedPath} onOpenFile={() => {}}
    unifiedMenu={{ controller: f.controller, surface: "viewer-tree" }} />;
  await f.render(tree());
  const shadow = () => required(container.querySelector("file-tree-container")?.shadowRoot);
  const row = () => query(`button[data-item-path="${path}"]`, shadow());
  await eventually(() => expect(row()).toBeTruthy());
  const add = spyOn(shadow(), "addEventListener");
  const remove = spyOn(shadow(), "removeEventListener");
  const clock = spyOn(performance, "now");
  try {
    for (const exit of ["scroll", "escape", "target", "workspace", "unmount"] as const) {
      add.mockClear();
      remove.mockClear();
      // Subtracting this fractional start from its 100 ms deadline rounds below 100.
      const openedAt = 950.000001;
      clock.mockReturnValue(openedAt);
      await rightClick(row());
      await eventually(() => expect(labels()).toContain("Download"));
      const capture = required(add.mock.calls.find(([event, , options]) => event === "scroll" && options === true));
      if (exit === "scroll") {
        clock.mockReturnValue(openedAt + 99);
        await dispatch(row(), new Event("scroll"));
        expect(labels()).toContain("Download");
        expect(remove).not.toHaveBeenCalledWith(...capture);
        clock.mockReturnValue(openedAt + 100);
        await dispatch(row(), new Event("scroll"));
      } else if (exit === "escape") {
        await press(item("Download"), "Escape");
      } else if (exit === "target") {
        await f.render(tree("work", path));
      } else if (exit === "workspace") {
        await f.render(tree("another-workspace", path));
      } else {
        await f.render(null);
      }
      await eventually(() => expect(labels()).toEqual([]));
      expect(remove.mock.calls.filter(([event, listener, options]) => event === capture[0] && listener === capture[1] && options === true)).toHaveLength(1);
      if (exit !== "unmount") await eventually(() => expect(row()).toBeTruthy());
    }
  } finally {
    clock.mockRestore();
    add.mockRestore();
    remove.mockRestore();
  }
});

for (const surface of ["viewer-tree", "working-folder-tree"] as const) {
  test(`${surface} keeps its legacy behavior off and uses the exact workspace file and shadow focus with the flag on`, async () => {
    const f = fixture();
    const legacy = mock(() => {});
    const tree = (flag: boolean, selectedPath = "") => <>
      <button type="button">Outside the tree</button>
      <WorkspaceFileTree client={f.client} workspaceId="work" workspaceName="Fixture" selectedPath={selectedPath} onOpenFile={() => {}}
        fileActions={surface === "viewer-tree" ? [{ id: "legacy", label: "Legacy tree action", run: legacy }] : undefined}
        unifiedMenu={flag ? { controller: f.controller, surface } : undefined} />
    </>;
    await f.render(tree(false));
    const shadow = await (async () => {
      await eventually(() => expect(container.querySelector("file-tree-container")?.shadowRoot).toBeTruthy());
      return required(container.querySelector("file-tree-container")?.shadowRoot);
    })();
    const row = () => query<HTMLButtonElement>(`button[data-item-path="${path}"]`, shadow);
    await eventually(() => expect(row()).toBeTruthy());
    await rightClick(row());
    if (surface === "viewer-tree") {
      await eventually(() => expect(labels()).toEqual(["Legacy tree action"]));
      await click(query('[role="menuitem"]', container));
      expect(legacy).toHaveBeenCalledTimes(1);
    } else {
      expect(labels()).toEqual([]);
      await press(row(), "Escape");
    }
    const menuButton = query('[data-type="context-menu-trigger"]', shadow);
    await eventually(() => expect(menuButton.getAttribute("aria-expanded")).toBe("false"));
    await f.render(tree(true));
    await eventually(() => expect(row()).toBeTruthy());
    const freeze = spyOn(DOMRect, "fromRect");
    try {
      await rightClick(row());
      await eventually(() => expect(labels()).toEqual(["Open in panel", "Download", "Copy path"]));
      expect(freeze).toHaveBeenCalledWith(expect.objectContaining({ x: 16, y: 24, width: 0, height: 0 }));
      await eventually(() => expect(menuButton.getAttribute("aria-expanded")).toBe("false"));
    } finally {
      freeze.mockRestore();
    }
    await click(item("Download"));
    await eventually(() => expect(f.client.downloadWorkspaceFile).toHaveBeenCalledWith("work", path, { fileScope: "workspace", sessionId: "chat" }));
    expect(f.client.resolveArtifacts).not.toHaveBeenCalled();
    await eventually(() => expect(shadow.activeElement).toBe(row()));
    await press(row(), "F10", true);
    await eventually(() => expect(labels()).toContain("Download"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 110)); });
    await dispatch(row(), new Event("scroll", { bubbles: false, composed: false }));
    await eventually(() => expect(labels()).toEqual([]));
    await rightClick(row());
    await eventually(() => expect(labels()).toContain("Download"));
    await press(item("Download"), "Escape");
    await eventually(() => expect(shadow.activeElement).toBe(row()));
    await rightClick(row());
    await eventually(() => expect(labels()).toContain("Download"));
    await f.render(tree(true, path));
    await eventually(() => expect(labels()).toEqual([]));
    const outside = button("Outside the tree");
    const focus = spyOn(row(), "focus");
    try {
      await rightClick(row());
      await eventually(() => expect(labels()).toContain("Download"));
      focus.mockClear();
      await dispatch(outside, new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
      await click(outside);
      await eventually(() => expect(labels()).toEqual([]));
      expect(focus).not.toHaveBeenCalled();
      await rightClick(row());
      await eventually(() => expect(labels()).toContain("Download"));
      const menuItem = item("Download");
      await act(async () => menuItem.focus());
      const afterGuard = required(Array.from(container.querySelectorAll<HTMLElement>('[data-type="outside"]')).at(-1));
      focus.mockClear();
      await dispatch(afterGuard, new FocusEvent("focusin", { bubbles: true, relatedTarget: menuItem }));
      await eventually(() => expect(labels()).toEqual([]));
      expect(focus).not.toHaveBeenCalled();
      await rightClick(row());
      await eventually(() => expect(labels()).toContain("Download"));
      row().remove();
      focus.mockClear();
      await press(item("Download"), "Escape");
      await eventually(() => expect(labels()).toEqual([]));
      expect(focus).not.toHaveBeenCalled();
    } finally {
      focus.mockRestore();
    }
  });
}
