import { afterAll, afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { serializeMenuActions } from "../src/components/ui/action-menu-model";
import { buildFileActions, toMenuActions } from "../src/components/ui/file-actions/build-file-actions";
import { canPreviewInPanel } from "../src/components/ui/file-actions/can-preview-in-panel";
import { FILE_ACTION_LABEL_KEYS, type FileActionController, type FileActionDescriptor, type FileActionPreview, type FileActionRuntime, type FileActionSurface, type FileActionTarget, type FileEditorSaveState } from "../src/components/ui/file-actions/types";
import en from "../src/i18n/locales/en";
import { copyFilePath } from "../src/react-app/domains/session/artifacts/file-actions/copy-file-path";
import { getFileEditorState, useFileEditorState } from "../src/react-app/domains/session/artifacts/file-actions/file-editor-state";
import { normalizeAttachmentFileActionTarget, normalizeCompactFileActionTarget, normalizeFileActionTarget, normalizeMarkdownFileActionTarget, normalizeWorkspaceTreeFileActionTarget } from "../src/react-app/domains/session/artifacts/file-actions/normalize-file-action-target";
import { sameOpenTargets, type OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";
import { fileOriginForRuntime, openTargetFromLocalPath, planFileOpen, verifySessionOpenTargets } from "../src/react-app/domains/session/artifacts/resolve-open-target";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing fixture");
  return value;
}

const mac: FileActionRuntime = { runtimeKey: "mac", desktop: true, origin: "local", os: "macos", workspaceAvailable: true };
const linux: FileActionRuntime = { ...mac, runtimeKey: "linux", os: "linux" };
const windows: FileActionRuntime = { ...mac, runtimeKey: "windows", os: "windows" };
const remote: FileActionRuntime = { ...mac, runtimeKey: "remote", origin: "remote" };
const web: FileActionRuntime = { ...remote, runtimeKey: "web", desktop: false, os: undefined };
const unknown: FileActionRuntime = { ...mac, runtimeKey: "unknown", origin: "unknown" };
const clientless: FileActionRuntime = { ...unknown, workspaceAvailable: false, desktop: false };
const scoped = { kind: "scoped-file", scope: "workspace", name: "report.md", path: "report.md", preview: "markdown", verification: "verified-present", native: { path: "/workspace/report.md", access: "open" } } as const satisfies FileActionTarget;
const conversation = { ...scoped, scope: "conversation", sourceSessionId: "chat-1" } as const satisfies FileActionTarget;
const outside = { kind: "reference", reference: "/somewhere/report.md", name: scoped.name, preview: scoped.preview, verification: "verified-present", native: { path: "/somewhere/report.md", access: "reveal" } } as const satisfies FileActionTarget;
const unverified = { kind: "reference", reference: "report.md", name: scoped.name, preview: scoped.preview, verification: "unverified" } as const satisfies FileActionTarget;
const missing = { ...unverified, verification: "verified-missing" } as const satisfies FileActionTarget;
const verificationError = { ...unverified, verification: "verification-error" } as const satisfies FileActionTarget;
const link = { kind: "url", url: "https://example.com/", name: "Example" } as const satisfies FileActionTarget;
const blob = { kind: "inline-download", url: "blob:sample", name: "sample.bin" } as const satisfies FileActionTarget;
const data = { kind: "inline-download", url: "data:text/plain,hello", name: "sample.txt" } as const satisfies FileActionTarget;
const unsupported = { kind: "unsupported", name: "unavailable" } as const satisfies FileActionTarget;
const textDirty = { editor: "text", status: "dirty", flushSave: async () => true } as const satisfies FileEditorSaveState;
const textSaving = { editor: "text", status: "saving", flushSave: async () => true } as const satisfies FileEditorSaveState;
const textFailed = { editor: "text", status: "save-failed" } as const satisfies FileEditorSaveState;
const sheetDirty = { editor: "spreadsheet", status: "dirty" } as const satisfies FileEditorSaveState;
const sheetSaving = { editor: "spreadsheet", status: "saving" } as const satisfies FileEditorSaveState;
const sheetFailed = { editor: "spreadsheet", status: "save-failed" } as const satisfies FileEditorSaveState;
const surfaces = ["markdown", "artifact-header", "viewer-tree", "working-folder-tree", "session-file-row", "workspace-file-row", "attachment", "readonly-transcript"] as const satisfies readonly FileActionSurface[];

function actions(target: FileActionTarget, runtime: FileActionRuntime, surface: FileActionSurface = "markdown", editorState?: FileEditorSaveState) {
  return buildFileActions({ target, runtime, surface, editorState });
}

function signature(items: readonly FileActionDescriptor[]) {
  return items.map((item) => item.type === "separator" ? "|" : [item.label, item.disabledReason, item.hint].filter(Boolean).map((key) => key?.replace("file_actions.", "")).join(":")).join(" ");
}

describe("file action policy", () => {
  const goldens: ReadonlyArray<[string, FileActionTarget, FileActionRuntime, string, FileActionSurface?, FileEditorSaveState?]> = [
    ["local Mac", scoped, mac, "open_in_panel open_default open_with | reveal_finder save_copy | copy_path"],
    ["local Windows", scoped, windows, "open_in_panel open_default | reveal_explorer save_copy | copy_path"],
    ["local Linux", scoped, linux, "open_in_panel open_default open_with | reveal_file_manager save_copy | copy_path"],
    ["local without a known OS", scoped, { ...mac, os: undefined }, "open_in_panel | save_copy | copy_path"],
    ["remote Desktop", scoped, remote, "open_in_panel | download | copy_path"],
    ["remote conversation", conversation, remote, "open_in_panel | download | copy_relative_path:relative_to_chat_folder"],
    ["remote conversation header", conversation, remote, "download | copy_relative_path:relative_to_chat_folder", "artifact-header"],
    ["local conversation", conversation, mac, "open_in_panel open_default open_with | reveal_finder save_copy | copy_path"],
    ["web workspace", scoped, web, "open_in_panel | download | copy_path"],
    ["web conversation", conversation, web, "open_in_panel | download | copy_relative_path:relative_to_chat_folder"],
    ["unknown origin", scoped, unknown, "open_in_panel | download | copy_path"],
    ["clientless transcript", unverified, clientless, "copy_path", "readonly-transcript"],
    ["mac header", scoped, mac, "open_default open_with | reveal_finder save_copy | copy_path", "artifact-header"],
    ["outside workspace", outside, mac, "reveal_finder | copy_path"],
    ["unverified reference", unverified, mac, "open_in_panel | save_copy | copy_path"],
    ["unable to verify, can retry", verificationError, remote, "open_in_panel | download | copy_path"],
    ["missing reference", missing, mac, "open_in_panel:file_not_found | save_copy:file_not_found | copy_path"],
    ["missing conversation", { ...conversation, verification: "verified-missing" }, remote, "open_in_panel:file_not_found | download:file_not_found | copy_path"],
    ["text dirty", scoped, mac, "open_in_panel open_default open_with | reveal_finder save_copy | copy_path", "markdown", textDirty],
    ["text saving", scoped, mac, "open_in_panel open_default open_with | reveal_finder save_copy | copy_path", "markdown", textSaving],
    ["text failed", scoped, mac, "open_in_panel open_default:save_failed open_with:save_failed | reveal_finder save_copy:save_failed | copy_path", "markdown", textFailed],
    ["spreadsheet dirty", scoped, windows, "open_in_panel open_default:save_changes_first | reveal_explorer save_copy:save_changes_first | copy_path", "markdown", sheetDirty],
    ["spreadsheet saving", scoped, linux, "open_in_panel open_default:save_changes_first open_with:save_changes_first | reveal_file_manager save_copy:save_changes_first | copy_path", "markdown", sheetSaving],
    ["spreadsheet failed", scoped, web, "open_in_panel | download:save_failed | copy_path", "markdown", sheetFailed],
    ["external file", { ...scoped, preview: "external" }, mac, "open_default open_with | reveal_finder save_copy | copy_path"],
    ["Office outline", { ...scoped, path: "present.pptx", preview: "slides" }, web, "open_in_panel | download | copy_path"],
    ["legacy slide file", { ...scoped, path: "present.ppt", preview: "slides" }, web, "download | copy_path"],
    ["blob local", blob, mac, "download"],
    ["data web", data, web, "download"],
    ["URL without a runtime", link, clientless, "open_in_browser | copy_link"],
    ["URL in viewer", link, mac, "open_in_browser | copy_link", "artifact-header"],
    ["unsupported target", unsupported, mac, ""],
  ];
  for (const [name, target, runtime, expected, surface, state] of goldens) {
    test(`golden: ${name}`, () => { expect(signature(actions(target, runtime, surface, state))).toBe(expected); });
  }

  test("the preview predicate matches the actual panel, including Office and spreadsheet extensions", () => {
    const cases: ReadonlyArray<[FileActionPreview, string, boolean]> = [
      ["markdown", "a.mmd", true], ["code", "a.ts", true], ["html", "a.html", true],
      ["image", "a.webp", true], ["pdf", "a.pdf", true], ["text", "a.log", true],
      ["sheet", "a.csv", true], ["sheet", "a.tsv", true], ["sheet", "a.XLSX", true], ["sheet", "a.xls", false],
      ["document", "a.DOCX", true], ["document", "a.doc", false], ["slides", "a.PPTX", true],
      ["slides", "a.ppt", false], ["slides", "a.odp", false], ["slides", "a.key", false], ["slides", "a.pot", false],
      ["external", "a.bin", false], ["browser", "https://example.com", false],
    ];
    for (const [preview, path, supported] of cases) {
      expect(canPreviewInPanel({ preview, path })).toBe(supported);
      expect(canPreviewInPanel({ preview, path }, true)).toBe(supported);
    }
    expect(canPreviewInPanel({ preview: "slides", path: "deck.POTX" })).toBe(false);
    expect(canPreviewInPanel({ preview: "slides", path: "deck.POTX" }, true)).toBe(true);
  });

  test("sandboxed loopback, Web/Den, and remote Desktop do not get local actions", () => {
    const loopbacks = ["http://localhost:8123", "http://127.0.0.1:8123", "http://[::1]:8123"];
    for (const serverUrl of loopbacks) {
      expect(fileOriginForRuntime({ desktop: true, serverUrl })).toBe("local");
      for (const origin of [fileOriginForRuntime({ desktop: true, serverUrl, sandboxBackend: "daytona" }), fileOriginForRuntime({ desktop: false, serverUrl })]) {
        expect(origin).toBe("remote");
        expect(signature(actions(scoped, { ...mac, origin }))).toBe("open_in_panel | download | copy_path");
      }
    }
    expect(fileOriginForRuntime({ desktop: true, serverUrl: "https://worker.example" })).toBe("remote");
    expect(fileOriginForRuntime({ desktop: true, serverUrl: "misconfigured" })).toBe("unknown");
  });

  test("English contains every file-action label in the typed vocabulary", () => {
    expect(Object.keys(en).filter((key) => key.startsWith("file_actions.")).sort()).toEqual([...FILE_ACTION_LABEL_KEYS].sort());
    for (const key of FILE_ACTION_LABEL_KEYS) expect(en[key].trim()).not.toBe("");
  });

  test("static descriptors can back a native MenuAction adapter without dispatching a submenu trigger", async () => {
    const execute = mock(async () => true);
    const menu = toMenuActions(actions(scoped, mac, "markdown", textFailed), (key) => en[key], execute);
    expect(menu).toContainEqual(expect.objectContaining({ id: "open-default", disabled: true, disabledReason: "Couldn't save your changes" }));
    expect(menu).not.toContainEqual(expect.objectContaining({ id: "open-with" }));
    const copy = menu.find((item) => item.type === "item" && item.id === "copy-path");
    if (copy?.type === "item") await copy.onSelect?.();
    expect(execute).toHaveBeenCalledWith({ kind: "copy-path" });
  });

  test("native Copy relative path renders the description in its label, not as a shortcut", () => {
    const menu = toMenuActions(actions(conversation, remote), (key) => en[key], async () => true);
    const copy = menu.find((item) => item.type === "item" && item.id === "copy-path");
    expect(copy).toBeDefined();
    if (copy?.type !== "item") throw new Error("Missing Copy relative path");
    expect(copy.shortcutHint).toBeUndefined();
    expect(copy.label).toBe("Copy relative path (Relative to this chat's folder)");
    expect(serializeMenuActions(menu)).toContainEqual(expect.objectContaining({ id: "copy-path", label: copy.label }));
  });

  test("every pair of policy dimensions participates in the cross-surface parity invariant", () => {
    const runtimes = [mac, linux, windows, web, remote, unknown, clientless];
    const targets = [scoped, conversation, outside, unverified, missing, verificationError, link, data, blob, unsupported];
    const states = [undefined, textDirty, textSaving, textFailed, sheetDirty, sheetSaving, sheetFailed];
    for (const runtime of runtimes) for (const target of targets) for (const editorState of states) {
      const initial = actions(target, runtime, "markdown", editorState);
      const menuItems = initial.filter((action) => action.type === "item");
      expect(new Set(menuItems.map((item) => item.id)).size).toBe(menuItems.length);
      for (const [index, action] of initial.entries()) {
        if (action.type === "separator") {
          expect(initial[index - 1]?.type).toBe("item");
          expect(initial[index + 1]?.type).toBe("item");
        }
      }
      for (const surface of surfaces) {
        if (surface === "artifact-header") {
          let expected = initial.filter((action) => action.type !== "item" || action.id !== "open-in-panel");
          if (expected[0]?.type === "separator") expected = expected.slice(1);
          expect(actions(target, runtime, surface, editorState)).toEqual(expected);
        } else {
          expect(actions(target, runtime, surface, editorState)).toEqual(initial);
        }
      }
    }
  });
});

const localContext = { origin: "local", workspaceRoot: "/workspace", sourceSessionId: "chat-1" } as const;
const remoteContext = { origin: "remote", workspaceRoot: "/srv/workspace", sourceSessionId: "chat-1" } as const;

function openTarget(value: string, metadata: Partial<OpenTarget> = {}): OpenTarget {
  return { ...required(openTargetFromLocalPath(value)), ...metadata };
}

test("workspace tree, compact rows, resolved Markdown, and OpenTarget agree on scoped identity", () => {
  const raw = openTarget("report.md", { exists: true, fileScope: "workspace", resolvedPath: "/workspace/report.md" });
  const targets = [
    normalizeWorkspaceTreeFileActionTarget({ path: raw.value }, localContext),
    normalizeCompactFileActionTarget(raw, localContext),
    normalizeMarkdownFileActionTarget({ href: raw.value, target: raw, directory: "/workspace/unrelated/" }, localContext),
    normalizeFileActionTarget(raw, localContext),
  ];
  for (const target of targets) {
    expect(target).toMatchObject({ kind: "scoped-file", scope: "workspace", path: raw.value, native: scoped.native });
    expect(actions(target, mac)).toEqual(actions(scoped, mac));
  }
  expect(normalizeMarkdownFileActionTarget({ href: "report%2520.xlsx", decode: true, directory: "docs/" }, remoteContext)).toMatchObject({
    kind: "reference", reference: "report%20.xlsx", pathHints: ["docs/report%20.xlsx"],
  });
});

test("local outside-workspace Markdown paths offer Finder reveal and Copy path before verification", () => {
  const context = { ...localContext, workspaceRoot: "/Users/me/workspace", homeDir: "/Users/me" };
  for (const [href, path] of [
    ["/Users/me/Downloads/report.pdf", "/Users/me/Downloads/report.pdf"],
    ["~/Downloads/report.pdf", "/Users/me/Downloads/report.pdf"],
    ["file:///Users/me/Desktop/a.txt", "/Users/me/Desktop/a.txt"],
  ] as const) {
    const target = normalizeMarkdownFileActionTarget({ href }, context);
    expect(target).toMatchObject({ kind: "reference", verification: "unverified", native: { path, access: "reveal" } });
    expect(signature(actions(target, mac))).toBe("reveal_finder | copy_path");
  }
  const inWorkspace = normalizeMarkdownFileActionTarget({ href: "~/workspace/report.pdf" }, context);
  expect(signature(actions(inWorkspace, mac))).toBe("open_in_panel | save_copy | copy_path");
});

test("tree entries and resolved Markdown retain non-drive colons in workspace filenames", () => {
  const path = "notes 10:30.md";
  const tree = normalizeWorkspaceTreeFileActionTarget({ path }, localContext);
  const markdown = normalizeMarkdownFileActionTarget({ href: path, target: openTarget(path, { fileScope: "workspace", exists: true }) }, localContext);
  for (const target of [tree, markdown]) {
    expect(target).toMatchObject({ kind: "scoped-file", scope: "workspace", path, native: { path: `/workspace/${path}`, access: "open" } });
  }
  expect(actions(tree, mac)).toEqual(actions(markdown, mac));
  expect(normalizeWorkspaceTreeFileActionTarget({ path: "C:notes.md" }, localContext).kind).toBe("unsupported");
  expect(normalizeWorkspaceTreeFileActionTarget({ path: "notes\u007f.md" }, localContext).kind).toBe("unsupported");
});

test("copy uses only local resolved absolute paths and preserves verified remote relative identities verbatim", () => {
  const path = "deliverables/my%20report.md";
  const absolute = `/srv/workspace/session/${path}`;
  const raw = openTarget(path, { exists: true, resolvedPath: absolute, fileScope: "conversation" });
  for (const context of [localContext, remoteContext]) {
    const target = normalizeFileActionTarget(raw, context);
    if (target.kind !== "scoped-file") throw new Error("Expected a scoped target");
    expect(copyFilePath(target, context)).toEqual(context.origin === "local"
      ? { text: absolute, relativeToChatFolder: false } : { text: path, relativeToChatFolder: true });
  }
  const remoteWorkspace = normalizeFileActionTarget({ ...raw, fileScope: "workspace" }, remoteContext);
  if (remoteWorkspace.kind !== "scoped-file") throw new Error("Expected a workspace file");
  expect(JSON.stringify(remoteWorkspace)).not.toContain(absolute);
  expect(copyFilePath(remoteWorkspace, remoteContext)).toEqual({ text: path, relativeToChatFolder: false });
  expect(copyFilePath({ ...remoteWorkspace, verification: "verified-missing", reference: "report.md" }, remoteContext)).toEqual({ text: "report.md", relativeToChatFolder: false });
  expect(copyFilePath({ ...unverified, reference: "`docs/report.md:2`" }, localContext)).toEqual({ text: "docs/report.md", relativeToChatFolder: false });
});

test("remote file attachments recover the inbox path, while inline and URL attachments stay distinct", () => {
  const path = ".opencode/openwork/inbox/chat-attachments/chat-42/key-my%20file.txt";
  const part = { type: "file", mediaType: "text/plain", filename: "my%20file.txt", url: `file:///srv/private/${path.replace("%", "%25")}` } as const;
  const inbox = normalizeAttachmentFileActionTarget(part, remoteContext);
  expect(inbox).toMatchObject({ kind: "scoped-file", path, scope: "workspace", verification: "unverified" });
  expect(JSON.stringify(inbox)).not.toContain("/srv/private");
  expect(signature(actions(inbox, remote))).toBe("open_in_panel | download | copy_path");
  expect(normalizeAttachmentFileActionTarget({ ...part, url: "blob:fixture" }, localContext).kind).toBe("inline-download");
  expect(normalizeAttachmentFileActionTarget({ ...part, url: "data:text/plain,hello" }, localContext).kind).toBe("inline-download");
  expect(normalizeAttachmentFileActionTarget({ ...part, url: "https://example.com/" }, localContext).kind).toBe("url");
  expect(normalizeAttachmentFileActionTarget({ ...part, url: "javascript:alert(1)" }, localContext).kind).toBe("unsupported");
});

test("a verification error changes target equality and does not claim a file is missing", async () => {
  const file = openTarget("report.md");
  const failed = { ...file, verification: "verification-error" } as const;
  expect(sameOpenTargets([file], [failed])).toBe(false);
  expect(sameOpenTargets([failed], [{ ...failed }])).toBe(true);
  const context = { origin: "remote", canOpenLocally: false } as const;
  expect(await planFileOpen(failed, context)).toMatchObject({ kind: "unavailable", reason: "verification-error" });
  expect(await planFileOpen(file, { ...context, findInWorkspace: async () => { throw new Error("offline"); } })).toMatchObject({ kind: "unavailable", reason: "verification-error" });
  expect(await planFileOpen(file, { ...context, findInWorkspace: async () => null })).toEqual({ kind: "unavailable", message: "This file is on another machine or is no longer available." });
  expect(await planFileOpen(file, { origin: "local", canOpenLocally: true, findInWorkspace: async () => { throw new Error("offline"); }, findOnComputer: async () => null })).toMatchObject({ kind: "unavailable", reason: "verification-error" });
});

test("bulk session verification keeps links and does not mark files missing on connection failure", async () => {
  const file = openTarget("report.md", { exists: true, verification: "verified-present" });
  const url: OpenTarget = { id: "url", kind: "url", name: link.name, value: link.url, preview: "browser", confidence: 100, reason: "link" };
  const resolveArtifacts = mock(async () => { throw new Error("offline"); });
  const input = [file, url];
  expect(await verifySessionOpenTargets({ resolveArtifacts }, "worker", input, "chat")).toEqual([
    { ...file, exists: undefined, verification: "verification-error" }, { ...url, exists: true },
  ]);
  expect(resolveArtifacts).toHaveBeenCalledWith("worker", input, { sessionId: "chat" });
  const present = mock(async () => ({ items: [openTarget("report.md", { exists: false })] }));
  expect(await verifySessionOpenTargets({ resolveArtifacts: present }, "worker", [file], "chat"))
    .toEqual([{ ...file, exists: false, verification: "verified-missing" }]);
});

test("explicit preview rejects both native-only resolution and unsupported workspace files", async () => {
  const target = openTarget("/work/report.txt");
  const plan = await planFileOpen(target, {
    origin: "local", canOpenLocally: true, workspaceRoot: "/work", intent: "preview",
    findInWorkspace: async () => null, findOnComputer: async (path) => path,
  });
  expect(plan).toMatchObject({ kind: "unavailable", reason: "preview-unavailable" });
  expect(await planFileOpen(openTarget("report.ppt", { exists: true }), {
    origin: "remote", canOpenLocally: false, intent: "preview",
  })).toMatchObject({ kind: "unavailable", reason: "preview-unavailable" });
});

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { LinkActionMenu } = await import("../src/components/markdown/link-action-menu");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { openSessionFile } = await import("../src/react-app/domains/session/artifacts/open-session-file");
const { FileActionMenu } = await import("../src/components/ui/file-actions/file-action-menu");
const { DropdownMenuTrigger } = await import("../src/components/ui/dropdown-menu");
const { createFileActionController } = await import("../src/react-app/domains/session/artifacts/file-actions/run-file-action");

let root: Root | undefined;
let host: HTMLElement | undefined;
const desktopBackup = window.__OPENWORK_ELECTRON__;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  window.__OPENWORK_ELECTRON__ = desktopBackup;
  useFileEditorState.setState({ entries: new Map() });
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function client(baseUrl: string, file = openTarget("report.md", { exists: true, fileScope: "workspace" })) {
  return {
    baseUrl,
    resolveArtifacts: mock(async () => ({ items: [file] })),
    downloadWorkspaceFile: mock(async () => ({ data: new Uint8Array([0, 255, 128, 42]).buffer, contentType: "application/octet-stream", filename: file.name })),
  };
}

test("legacy session preview reports native-only files without invoking desktop open or reveal", async () => {
  const nativePath = "/home/user/outside/report.md";
  const invokeDesktop = mock(async (command: string) => {
    if (command === "__homeDir") return "/home/user";
    if (command === "__resolveChatFilePath") return nativePath;
    throw new Error(`Unexpected IPC: ${command}`);
  });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const info = spyOn(toast, "info").mockReturnValue("preview-fixture");
  const onPreview = mock(() => {});
  const boundClient = client("http://localhost:8765");
  boundClient.resolveArtifacts.mockResolvedValueOnce({ items: [] });
  try {
    await openSessionFile({ desktop: true, client: boundClient, runtimeWorkspaceId: "work", workspaceRoot: "/workspace" }, openTarget(nativePath), { intent: "preview" }, "chat", onPreview);
    expect(invokeDesktop.mock.calls.map(([command]) => command)).toContain("__resolveChatFilePath");
    expect(invokeDesktop.mock.calls.every(([command]) => command === "__resolveChatFilePath" || command === "__homeDir")).toBe(true);
    expect(info).toHaveBeenCalledWith("This file can't be opened in the panel.", expect.objectContaining({ action: expect.any(Object) }));
    expect(onPreview).not.toHaveBeenCalled();
  } finally {
    info.mockRestore();
  }
});

test("legacy named-app failure invokes only the named-app IPC and copies the discovered path on recovery", async () => {
  const nativePath = "/workspace/nested/report.md";
  const invokeDesktop = mock(async (command: string, ..._args: unknown[]) => {
    if (command === "__openWithApp") return "The selected app declined the file.";
    throw new Error(`Unexpected IPC: ${command}`);
  });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const error = spyOn(toast, "error").mockReturnValue("named-app-fixture");
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const boundClient = client("http://localhost:8765");
  const onPreview = mock(() => {});
  try {
    await openSessionFile({ desktop: true, client: boundClient, runtimeWorkspaceId: "work", workspaceRoot: "/workspace" }, openTarget("report.md"), { appName: app.name, appPath: app.appPath, nativePath }, "chat", onPreview);
    expect(invokeDesktop.mock.calls).toEqual([["__openWithApp", nativePath, app.appPath, "/workspace"]]);
    expect(boundClient.resolveArtifacts).not.toHaveBeenCalled();
    expect(onPreview).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("Couldn't open report.md with Example Editor", { description: "The selected app declined the file.", action: { label: "Copy path", onClick: expect.any(Function) } });
    const action = required(error.mock.calls[0]?.[1]?.action);
    if (typeof action !== "object" || !("onClick" in action)) throw new Error("Missing copy recovery");
    Reflect.apply(action.onClick, undefined, []);
    expect(copy).toHaveBeenCalledWith(nativePath);
  } finally {
    error.mockRestore();
    copy.mockRestore();
  }
});

test("unverified local Reveal probes the exact path first and cannot reveal a missing file", async () => {
  const nativePath = "/Users/me/Downloads/report.pdf";
  let available = false;
  const invokeDesktop = mock(async (command: string, ..._args: unknown[]) => {
    if (command === "__resolveChatFilePath") return available ? nativePath : null;
    if (command === "__openWorkspaceFile") return { ok: true, action: "revealed" };
    throw new Error(`Unexpected IPC: ${command}`);
  });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const onError = mock(() => {});
  const controller = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "work", workspaceRoot: "/workspace", client: client("http://localhost:8765"), onError });
  const target = normalizeMarkdownFileActionTarget({ href: nativePath }, localContext);
  expect(await controller.execute(target, { kind: "reveal" })).toBe(false);
  expect(onError).toHaveBeenCalledWith({ title: "File not found" });
  expect(invokeDesktop.mock.calls).toEqual([["__resolveChatFilePath", nativePath]]);
  available = true;
  expect(await controller.execute(target, { kind: "reveal" })).toBe(true);
  expect(invokeDesktop.mock.calls).toEqual([
    ["__resolveChatFilePath", nativePath], ["__resolveChatFilePath", nativePath],
    ["__openWorkspaceFile", "/workspace", nativePath, { reveal: true }],
  ]);
});

test("split chats dispatch to their own runtime, workspace, file scope, and conversation", async () => {
  const localClient = client("http://127.0.0.1:8765");
  const remoteClient = client("http://127.0.0.1:8766", openTarget("report.md", { exists: true, fileScope: "conversation" }));
  const leftPreview = mock(async () => {});
  const rightPreview = mock(async () => {});
  const left = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "left", workspaceRoot: "/workspace", sessionId: "left-chat", client: localClient, onPreview: leftPreview });
  const right = createFileActionController({ runtimeKey: "sandbox", desktop: true, os: "macos", sandboxBackend: "daytona", workspaceId: "right", sessionId: "right-chat", client: remoteClient, onPreview: rightPreview });
  expect(right.runtime.origin).toBe("remote");
  await Promise.all([left.execute(unverified, { kind: "preview" }), right.execute({ ...unverified, sourceSessionId: "right-source" }, { kind: "preview" })]);
  expect(localClient.resolveArtifacts).toHaveBeenCalledWith("left", [expect.objectContaining({ value: "report.md" })], { search: true, sessionId: "left-chat" });
  expect(remoteClient.resolveArtifacts).toHaveBeenCalledWith("right", [expect.objectContaining({ value: "report.md" })], { search: true, sessionId: "right-source" });
  expect(leftPreview).toHaveBeenCalledWith(expect.objectContaining({ fileScope: "workspace" }), "left-chat");
  expect(rightPreview).toHaveBeenCalledWith(expect.objectContaining({ fileScope: "conversation" }), "right-source");
});

test("verified conversation worktree files can preview and save without allowing native app launches", async () => {
  const workspaceRoot = "/Users/me/ws";
  const resolvedPath = "/Users/me/.local/share/opencode/worktree/abc/report.md";
  const file = openTarget("report.md", { exists: true, fileScope: "conversation", resolvedPath });
  const target = normalizeFileActionTarget(file, { ...localContext, workspaceRoot });
  const boundClient = client("http://localhost:8765", file);
  const onPreview = mock(() => {});
  const onError = mock(() => {});
  const invokeDesktop = mock(async () => { throw new Error("Unexpected desktop IPC"); });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const controller = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "work", workspaceRoot, client: boundClient, onPreview, onError });
  expect(target).toMatchObject({ kind: "scoped-file", scope: "conversation", verification: "verified-present", native: { path: resolvedPath, access: "reveal" } });
  expect(signature(actions(target, controller.runtime))).toBe("open_in_panel | reveal_finder save_copy | copy_path");

  const savedNames: string[] = [];
  const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { savedNames.push(this.download); });
  try {
    expect(await controller.execute(target, { kind: "preview" })).toBe(true);
    expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ value: "report.md", fileScope: "conversation", resolvedPath }), "chat-1");
    expect(await controller.execute(target, { kind: "save-or-download" })).toBe(true);
    expect(boundClient.downloadWorkspaceFile).toHaveBeenCalledWith("work", "report.md", { sessionId: "chat-1", fileScope: "conversation" });
    expect(savedNames).toEqual(["report.md"]);
    expect(onError).not.toHaveBeenCalled();
    expect(await controller.execute(target, { kind: "default" })).toBe(false);
    expect(await controller.execute(target, { kind: "with-app", app, nativePath: resolvedPath })).toBe(false);
    expect(invokeDesktop).not.toHaveBeenCalled();
  } finally {
    click.mockRestore();
  }
});

test("Save a copy and remote inbox Download keep exact scoped paths, binary bytes, and analytics", async () => {
  const { featureAnalytics } = await import("../src/app/lib/analytics");
  const analytics = spyOn(featureAnalytics, "fileDownloaded").mockImplementation(() => {});
  const urls = spyOn(URL, "createObjectURL").mockReturnValue("blob:download-fixture");
  const clicks: string[] = [];
  const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicks.push(this.download); });
  const path = ".opencode/openwork/inbox/chat-attachments/chat-1/id-my%20report.txt";
  const part = { type: "file", filename: "my%20report.txt", mediaType: "text/plain", url: `file:///srv/private/${path.replace("%", "%25")}` } as const;
  const inboxFile = openTarget(path, { exists: true, fileScope: "workspace" });
  const localClient = client("http://127.0.0.1:8765", inboxFile);
  const remoteClient = client("https://worker.example", inboxFile);
  const copyText = mock(async () => {});
  const local = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "local", workspaceRoot: "/workspace", client: localClient, copyText });
  const remoteController = createFileActionController({ runtimeKey: "remote", desktop: true, workspaceId: "remote", client: remoteClient, copyText });
  try {
    for (const [controller, context, boundClient, workspaceId, label] of [
      [local, localContext, localClient, "local", "save_copy"],
      [remoteController, remoteContext, remoteClient, "remote", "download"],
    ] as const) {
      const attachment = normalizeAttachmentFileActionTarget(part, context);
      expect(attachment).toMatchObject({ verification: "unverified", native: undefined });
      expect(signature(actions(attachment, controller.runtime))).toBe(`open_in_panel | ${label} | copy_path`);
      expect(await controller.execute(attachment, { kind: "copy-path" })).toBe(true);
      expect(copyText).toHaveBeenLastCalledWith(path);
      expect(boundClient.resolveArtifacts).not.toHaveBeenCalled();
      expect(await controller.execute(attachment, { kind: "save-or-download" })).toBe(true);
      expect(boundClient.resolveArtifacts).toHaveBeenCalledWith(workspaceId, [expect.objectContaining({ value: path, fileScope: "workspace" })], { search: false, sessionId: "chat-1" });
      expect(boundClient.downloadWorkspaceFile).toHaveBeenCalledWith(workspaceId, path, { fileScope: "workspace", sessionId: "chat-1" });
      boundClient.resolveArtifacts.mockResolvedValueOnce({ items: [{ ...inboxFile, exists: false }] });
      expect(await controller.execute(attachment, { kind: "save-or-download" })).toBe(false);
      expect(boundClient.downloadWorkspaceFile).toHaveBeenCalledTimes(1);
    }
    expect(clicks).toEqual(["my%20report.txt", "my%20report.txt"]);
    expect(analytics).toHaveBeenCalledTimes(2);
    for (const [bytes] of urls.mock.calls) {
      expect([...new Uint8Array(await bytes.arrayBuffer())]).toEqual([0, 255, 128, 42]);
    }
  } finally {
    click.mockRestore();
    urls.mockRestore();
    analytics.mockRestore();
  }
});

test("unavailable blob attachments report a session-specific error instead of pretending to download", async () => {
  const onError = mock(() => {});
  const controller = createFileActionController({ runtimeKey: "web", desktop: false, onError });
  expect(await controller.execute({ ...blob, url: "blob:not-a-live-download" }, { kind: "save-or-download" })).toBe(false);
  expect(onError).toHaveBeenCalledWith({ title: "This attachment is no longer available in this session." });
});

const app = { name: "Example Editor", appPath: "/Applications/Example.app", icon: null };

test("named-app IPC uses discovery's exact path, awaits autosave, and never falls back when it fails", async () => {
  const timeline: string[] = [];
  const invokeDesktop = mock(async (command: string, ...args: unknown[]) => {
    timeline.push(command);
    if (command === "__getApplicationsForFile") return [app];
    if (command === "__openWithApp") {
      expect(args).toEqual([scoped.native.path, app.appPath, "/workspace"]);
      return "The app refused to open this file.";
    }
    throw new Error(`Unexpected IPC: ${command}`);
  });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const onError = mock(() => {});
  const copyText = mock(async () => {});
  const controller = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "left", workspaceRoot: "/workspace", client: client("http://localhost:8765"), onError, copyText });
  const identity = { runtimeKey: "local", workspaceId: "left", scope: "workspace", path: scoped.path } as const;
  let resolveSave: ((saved: boolean) => void) | undefined;
  const save = new Promise<boolean>((resolve) => { resolveSave = resolve; });
  const flushSave = mock(() => { timeline.push("flush"); return save; });
  useFileEditorState.getState().setFileState(identity, { editor: "text", status: "saving", flushSave });
  expect(await controller.loadCompatibleApps(scoped.native.path)).toEqual([app]);
  const execution = controller.execute(scoped, { kind: "with-app", nativePath: scoped.native.path, app });
  expect(timeline).toEqual(["__getApplicationsForFile", "flush"]);
  required(resolveSave)(true);
  expect(await execution).toBe(false);
  expect(timeline).toEqual(["__getApplicationsForFile", "flush", "__openWithApp"]);
  expect(invokeDesktop.mock.calls).toEqual([["__getApplicationsForFile", scoped.native.path], ["__openWithApp", scoped.native.path, app.appPath, "/workspace"]]);
  expect(onError).toHaveBeenCalledWith({ title: "Couldn't open report.md with Example Editor", description: "The app refused to open this file.", action: { label: "Copy path", onClick: expect.any(Function) } });
  expect(await controller.execute(scoped, { kind: "with-app", nativePath: "/workspace/another.md", app })).toBe(false);
  expect(invokeDesktop).toHaveBeenCalledTimes(2);
});

test("default open waits for a dirty text save and only launches a file inside the canonical workspace", async () => {
  const calls: string[] = [];
  let canonicalFile = "/private/workspace/report.md";
  const invokeDesktop = mock(async (command: string, ...args: unknown[]) => {
    calls.push(`${command}:${String(args[0])}`);
    if (command === "__resolveChatFilePath") return args[0] === "/workspace" ? "/private/workspace" : canonicalFile;
    if (command === "__openWorkspaceFile") return { ok: true, action: "opened" };
    throw new Error(`Unexpected IPC: ${command}`);
  });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const controller = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "left", workspaceRoot: "/workspace", client: client("http://localhost:8765"), onError: mock(() => {}) });
  const identity = { runtimeKey: "local", workspaceId: "left", scope: "workspace", path: scoped.path } as const;
  useFileEditorState.getState().setFileState(identity, { editor: "text", status: "dirty", flushSave: async () => { calls.push("flush"); return true; } });
  expect(await controller.execute(scoped, { kind: "default" })).toBe(true);
  expect(calls).toEqual(["flush", "__resolveChatFilePath:/workspace/report.md", "__resolveChatFilePath:/workspace", "__openWorkspaceFile:/workspace"]);
  expect(invokeDesktop.mock.calls.at(-1)).toEqual(["__openWorkspaceFile", "/workspace", scoped.native.path, { reveal: false }]);
  canonicalFile = "/private/outside/report.md";
  calls.length = 0;
  expect(await controller.execute(scoped, { kind: "default" })).toBe(false);
  expect(calls).toEqual(["flush", "__resolveChatFilePath:/workspace/report.md", "__resolveChatFilePath:/workspace"]);
});

test("default open reports main-process reveal fallback as an informational success", async () => {
  const invokeDesktop = mock(async (command: string) => {
    if (command === "__resolveChatFilePath") return scoped.native.path;
    if (command === "__openWorkspaceFile") return { ok: true, action: "revealed" };
    throw new Error(`Unexpected IPC: ${command}`);
  });
  Object.defineProperty(window, "__OPENWORK_ELECTRON__", { configurable: true, writable: true, value: { invokeDesktop } });
  const onError = mock(() => {});
  const info = spyOn(toast, "info").mockReturnValue("revealed-fixture");
  try {
    const controller = createFileActionController({ runtimeKey: "local", desktop: true, os: "macos", workspaceId: "work", workspaceRoot: "/workspace", client: client("http://localhost:8765"), onError });
    expect(await controller.execute(scoped, { kind: "default" })).toBe(true);
    expect(info).toHaveBeenCalledWith("This file points outside the workspace, so it was shown in its folder instead.");
    expect(onError).not.toHaveBeenCalled();
  } finally {
    info.mockRestore();
  }
});

test("dirty and saving text states always register a flush callback before dispatch", () => {
  const callbackRequired = { dirty: true, saving: true } satisfies {
    [Status in "dirty" | "saving"]: { editor: "text"; status: Status } extends FileEditorSaveState ? never : true;
  };
  const identity = { runtimeKey: "local", workspaceId: "work", scope: "workspace", path: scoped.path } as const;
  for (const state of [textDirty, textSaving]) {
    expect(callbackRequired[state.status]).toBe(true);
    useFileEditorState.getState().setFileState(identity, state);
    expect(getFileEditorState(identity)).toEqual({ editor: "text", status: state.status, flushSave: expect.any(Function) });
  }
});

test("dirty-state identity isolates same names across workspaces, runtimes, scope, and conversation", async () => {
  const identity = { runtimeKey: "local", workspaceId: "left", scope: "conversation", path: scoped.path, conversationSessionId: "chat-1" } as const;
  const { setFileState } = useFileEditorState.getState();
  setFileState(identity, sheetDirty);
  for (const unrelated of [{ ...identity, runtimeKey: "elsewhere" }, { ...identity, workspaceId: "right" }, { ...identity, scope: "workspace" } as const, { ...identity, conversationSessionId: "chat-2" }, { ...identity, path: "folder/report.md" }]) {
    expect(getFileEditorState(unrelated)).toBeUndefined();
  }
  expect(getFileEditorState(identity)).toEqual(sheetDirty);
  const boundClient = client("https://worker.example");
  const onError = mock(() => {});
  const controller = createFileActionController({ runtimeKey: "local", desktop: true, workspaceId: "left", sessionId: "chat-1", client: boundClient, onError });
  expect(await controller.execute(conversation, { kind: "save-or-download" })).toBe(false);
  expect(onError).toHaveBeenCalledWith({ title: "Save changes first" });
  expect(boundClient.downloadWorkspaceFile).not.toHaveBeenCalled();
  const flushSave = mock(async () => false);
  setFileState(identity, { ...textDirty, flushSave });
  expect(await controller.execute(conversation, { kind: "save-or-download" })).toBe(false);
  expect(flushSave).toHaveBeenCalledTimes(1);
  expect(boundClient.downloadWorkspaceFile).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith({ title: "Couldn't save your changes" });
  setFileState(identity, { editor: "text", status: "clean" });
  expect(getFileEditorState(identity)).toBeUndefined();
});

function menuController(loadCompatibleApps = mock(async () => [app])): FileActionController {
  return { runtime: mac, loadCompatibleApps, copyText: mock(async () => {}), execute: mock(async () => true) };
}

async function render(element: ReactNode) {
  if (!root) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  }
  await act(async () => root?.render(element));
}

function menuItem(label: string) {
  return required([...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent?.startsWith(label)));
}

async function press(element: HTMLElement, key: string) {
  await act(async () => {
    element.focus();
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

async function until(check: () => void) {
  for (let attempt = 0; attempt < 25; attempt++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 8)); });
    try { check(); return; } catch (error) { if (attempt === 24) throw error; }
  }
}

function menu(controller: FileActionController, open: boolean, editorState?: FileEditorSaveState) {
  return createElement(FileActionMenu, {
    controller, target: scoped, actions: actions(scoped, mac, "markdown", editorState), open,
    trigger: createElement(DropdownMenuTrigger, { children: "File actions" }),
  });
}

test("flag-off Markdown link menu offers panel preview only for supported file formats", async () => {
  const anchor = document.body.appendChild(document.createElement("button"));
  const onOpenTarget = mock(() => {});
  const platform = createDefaultPlatform();
  try {
    for (const [extension, supported] of [["ppt", false], ["key", false], ["odp", false], ["xls", false], ["doc", false], ["pptx", true], ["docx", true], ["xlsx", true]] as const) {
      const target = openTarget(`report.${extension}`);
      await render(createElement(PlatformProvider, { value: platform, children: createElement(LinkActionMenu, { target, anchor, onOpenTarget, onClose: () => {} }) }));
      const buttons = [...document.querySelectorAll("button")];
      expect(buttons.some((button) => button.textContent?.trim() === "Copy path")).toBe(true);
      expect(buttons.some((button) => button.textContent?.trim() === "Open in panel")).toBe(supported);
    }
  } finally {
    anchor.remove();
  }
});

test("an opened top-level FileActionMenu never needs a QueryClientProvider", async () => {
  const controller = menuController();
  await render(menu(controller, true));
  expect(menuItem("Open with").getAttribute("aria-expanded")).toBe("false");
  expect(menuItem("Open in panel")).toBeTruthy();
  expect(controller.loadCompatibleApps).not.toHaveBeenCalled();
  await render(menu(controller, true, textFailed));
  for (const label of ["Open in default app", "Open with", "Save a copy"]) {
    const item = menuItem(label);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    const description = document.getElementById(required(item.getAttribute("aria-describedby")));
    expect(description?.textContent).toBe("Couldn't save your changes");
    expect(item.contains(description)).toBe(true);
  }
});

test("Open With queries are lazy, fresh for an open menu, and cleared on close", async () => {
  const queryClient = new QueryClient();
  const controller = menuController();
  const tree = (open: boolean) => createElement(QueryClientProvider, { client: queryClient }, menu(controller, open));
  await render(tree(true));
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  await press(menuItem("Open with"), "ArrowRight");
  await until(() => expect(menuItem(app.name)).toBeTruthy());
  const query = required(queryClient.getQueryCache().getAll()[0]);
  expect(query.queryKey).toEqual(["open-with-apps", mac.runtimeKey, scoped.native.path, expect.any(String)]);
  expect(query.options.gcTime).toBe(0);
  expect(query.isStaleByTime(Infinity)).toBe(false);
  expect(query.isStaleByTime(0)).toBe(true);
  await press(menuItem(app.name), "ArrowLeft");
  await until(() => expect(menuItem("Open with").getAttribute("aria-expanded")).toBe("false"));
  await press(menuItem("Open with"), "ArrowRight");
  await until(() => expect(menuItem(app.name)).toBeTruthy());
  expect(controller.loadCompatibleApps).toHaveBeenCalledTimes(1);
  await render(tree(false));
  await until(() => expect(queryClient.getQueryCache().getAll()).toHaveLength(0));
  await render(tree(true));
  await press(menuItem("Open with"), "ArrowRight");
  await until(() => expect(menuItem(app.name)).toBeTruthy());
  expect(controller.loadCompatibleApps).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryCache().getAll()[0]?.queryKey).not.toEqual(query.queryKey);
});

test("Open With displays the same honest empty state when the service finds no apps", async () => {
  const controller = menuController(mock(async () => []));
  await render(createElement(QueryClientProvider, { client: new QueryClient() }, menu(controller, true)));
  await press(menuItem("Open with"), "ArrowRight");
  await until(() => expect(menuItem("No other apps found").getAttribute("aria-disabled")).toBe("true"));
});
