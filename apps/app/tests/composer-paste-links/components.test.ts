import { afterEach, expect, vi } from "vitest";
import { test } from "@openwork/testkit";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { $getRoot, $getSelection, $isRangeSelection, getNearestEditorFromDOMNode, SKIP_DOM_SELECTION_TAG, UNDO_COMMAND, REDO_COMMAND, KEY_ENTER_COMMAND } from "lexical";
import type { UIMessage } from "ai";
import { parseUserMarkdownLinks } from "../../src/react-app/domains/session/surface/composer/html-paste-links";
import { createPastedTextChip, insertDraftToken, resolvePastedTextPlaceholders, type PastedTextChip } from "../../src/react-app/domains/session/surface/composer/pasted-text";

const state = vi.hoisted(() => ({ enabled: false }));
const notices = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/react-app/domains/session/status/use-desktop-feature", () => ({
  useDesktopFeature: (key: string) => key === "composerPasteLinks" && state.enabled,
  useCloudChatAccess: () => ({ enabled: false, checking: false, client: null, organizationId: null }),
}));
vi.mock("@/react-app/domains/session/remote-threads/use-remote-helper-scope", () => ({ useRemoteHelperScope: () => null }));
vi.mock("@/components/ui/sonner", () => ({ toast: notices }));
vi.mock("@/components/model-select", () => ({ ModelSelect: () => null }));
vi.mock("@/react-app/domains/session/surface/composer/workspace-run-mode-menu", () => ({ WorkspaceRunModeMenu: () => null }));
vi.mock("@/react-app/domains/session/surface/composer/workspace-sandbox-mode-pill", () => ({ WorkspaceSandboxModePill: () => null }));
vi.mock("@/react-app/domains/connections/use-org-mcp-connections", () => ({ useOrgMcpConnections: () => ({ connections: [], loading: false, refresh: () => {} }) }));

const { ReactSessionComposer } = await import("../../src/react-app/domains/session/surface/composer/composer");
const { NewTaskComposer } = await import("../../src/react-app/domains/session/chat/new-task-composer");
const { PlatformProvider, createDefaultPlatform } = await import("../../src/react-app/kernel/platform");
const { MessageListProvider } = await import("../../src/components/chat/message-list-provider");
const { MessageList } = await import("../../src/components/chat/message-list");

type ComposerProps = Parameters<typeof ReactSessionComposer>[0];
const noop = () => {};
const asyncEmpty = async () => [];
let root: Root | undefined;
let client: QueryClient | undefined;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  client?.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  notices.success.mockClear();
  state.enabled = false;
});

async function mount(children: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => root?.render(createElement(QueryClientProvider, { client, children:
    createElement(PlatformProvider, { value: createDefaultPlatform(), children }),
  })));
  return host;
}

function composerProps(draft: string, onDraftChange: (value: string) => void): ComposerProps {
  return {
    draft, mentions: {}, onDraftChange, onSend: noop, onSteer: noop, onQueue: noop, onStop: noop,
    busy: false, steering: false, queuedCount: 0, disabled: false, statusLabel: "", modelPickerOpen: false,
    selectedModel: { providerID: "openai", modelID: "test-model" }, sessionId: "ses_paste_fixture",
    onModelPickerOpenChange: noop, onModelChange: noop, attachments: [], onAttachFiles: noop,
    onRemoveAttachment: noop, attachmentsEnabled: true, attachmentsDisabledReason: null,
    modelVariantLabel: "", modelVariant: null, onModelVariantChange: noop, agentLabel: "", selectedAgent: null,
    listAgents: asyncEmpty, onSelectAgent: noop, listCommands: asyncEmpty, recentFiles: [], searchFiles: asyncEmpty,
    onInsertMention: noop, onPasteText: noop, onUnsupportedFileLinks: noop, pastedText: [],
    onExpandPastedText: noop, onRemovePastedText: noop,
  };
}

async function composer(kind: "session" | "new-task" = "session", initial = "", overrides: Partial<ComposerProps> = {}) {
  let value = initial;
  const submitted: string[] = [];
  let change = (_value: string) => {};
  function Harness() {
    const [draft, setDraft] = useState(initial);
    const [parts, setParts] = useState<PastedTextChip[]>([]);
    value = draft;
    change = setDraft;
    if (kind === "new-task") return createElement(NewTaskComposer, { draft, onDraftChange: setDraft, busy: false, context: null, onRunTask: (text) => { submitted.push(text); } });
    return createElement(ReactSessionComposer, {
      ...composerProps(draft, setDraft),
      pasteLinks: state.enabled,
      pastedText: parts,
      onSend: () => { submitted.push(resolvePastedTextPlaceholders(draft, parts)); },
      onPasteText: (text, offset, count, options) => {
        const part = createPastedTextChip(text, count, options);
        setParts((items) => [...items, part]);
        if (!options?.editorOwnsDraft) setDraft((current) => insertDraftToken(current, `[pasted text ${part.label}]`, offset));
        return part;
      },
      onRemovePastedText: (id) => {
        const part = parts.find((item) => item.id === id);
        setParts((items) => items.filter((item) => item.id !== id));
        if (part) setDraft((current) => current.replace(`[pasted text ${part.label}]`, ""));
      },
      ...overrides,
    });
  }
  const host = await mount(createElement(Harness));
  const element = host.querySelector<HTMLElement>("[data-composer-editor]");
  if (!element) throw new Error("Missing composer editor");
  const editor = getNearestEditorFromDOMNode(element);
  await act(async () => {
    editor.update(() => { $getRoot().selectEnd(); }, { discrete: true, tag: SKIP_DOM_SELECTION_TAG });
  });
  return { host, element, editor, submitted, value: () => value, change: async (text: string) => { await act(async () => change(text)); } };
}

function clipboard(plain = "Read Guide", html = 'Read <a href="https://example.com/guide">Guide</a>') {
  const data = new DataTransfer();
  data.setData("text/plain", plain);
  if (html) data.setData("text/html", html);
  return data;
}
async function paste(element: HTMLElement, data = clipboard()) {
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  await act(async () => {
    element.focus();
    getNearestEditorFromDOMNode(element).update(() => { $getRoot().selectEnd(); }, { discrete: true });
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    element.dispatchEvent(event);
  });
  return event;
}
function revert() {
  const element = document.querySelector<HTMLElement>("[data-composer-editor]");
  if (!element) throw new Error("Missing composer editor");
  return getNearestEditorFromDOMNode(element).dispatchCommand(UNDO_COMMAND, undefined);
}
async function expandPlainChip(host: HTMLElement) {
  const button = host.querySelector<HTMLButtonElement>("[data-pasted-expand-label]");
  if (!button) throw new Error("Missing plain paste chip");
  expect(button.parentElement?.textContent).not.toContain("link");
  await act(async () => button.click());
}
function overflow() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 480, 60));
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(60);
}

test("flag off: the real session composer keeps plain text and does not parse HTML", async () => {
  const parser = vi.spyOn(DOMParser.prototype, "parseFromString");
  const view = await composer();
  const calls = parser.mock.calls.length;
  await paste(view.element);
  expect(view.value()).toBe("Read Guide");
  expect(view.value()).not.toContain("https://example.com/guide");
  expect(parser.mock.calls.length).toBe(calls);
  expect(notices.success).not.toHaveBeenCalled();
});

test("flag on: the shared session editor restores links and reverts exactly to original plain text", async () => {
  state.enabled = true;
  const view = await composer("session", "Before ");
  await paste(view.element);
  expect(view.value()).toBe("Before Read [Guide](https://example.com/guide)");
  expect(notices.success).not.toHaveBeenCalled();
  await act(async () => { revert(); });
  expect(view.value()).toBe("Before Read Guide");
  expect(view.host.querySelector("[data-pasted-expand-label]")).toBeNull();
  await act(async () => { revert(); });
  expect(view.value()).toBe("Before ");
});

test("plain-text revert preserves the actual replaced selection, not a previously committed caret", async () => {
  state.enabled = true;
  const view = await composer("session", "Before replace After");
  const node = document.createTreeWalker(view.element, NodeFilter.SHOW_TEXT).nextNode();
  if (!(node instanceof Text)) throw new Error("Expected plain text selection fixture");
  await act(async () => {
    const range = document.createRange();
    range.setStart(node, 7);
    range.setEnd(node, 14);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    view.element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard(), bubbles: true, cancelable: true }));
  });
  expect(view.value()).toBe("Before Read [Guide](https://example.com/guide) After");
  await act(async () => { revert(); });
  expect(view.value()).toBe("Before Read Guide After");
  await act(async () => { revert(); });
  expect(view.value()).toBe("Before replace After");
  const restored = view.editor.getEditorState().read(() => {
    const selection = $getSelection();
    return $isRangeSelection(selection) ? [selection.anchor.offset, selection.focus.offset, selection.getTextContent()] : null;
  });
  expect(restored).toEqual([7, 14, "replace"]);
});

test("editing after a linked paste resumes normal Undo instead of stripping its links", async () => {
  state.enabled = true;
  const view = await composer();
  await paste(view.element);
  const rich = view.value();
  await act(async () => view.editor.update(() => { $getRoot().selectEnd().insertText(" new work"); }, { discrete: true }));
  expect(view.value()).toBe(`${rich} new work`);
  await act(async () => { revert(); });
  expect(view.value()).toBe(rich);
  await act(async () => { revert(); });
  expect(view.value()).toBe("");
});

test("new-task composer uses the same flag, conversion, and plain-text revert", async () => {
  state.enabled = true;
  const view = await composer("new-task");
  await paste(view.element);
  expect(view.value()).toBe("Read [Guide](https://example.com/guide)");
  await act(async () => { revert(); });
  expect(view.value()).toBe("Read Guide");
});

test("flag off: new-task paste and folded chip retain the previous labels and payload", async () => {
  const view = await composer("new-task");
  overflow();
  await paste(view.element);
  expect(view.value()).toMatch(/^\[pasted text .* · 1 lines\]$/);
  const chip = view.host.querySelector("[data-pasted-expand-label]")?.parentElement;
  expect(chip?.textContent).toContain("1 line");
  expect(chip?.textContent).not.toContain("links");
  expect(notices.success).not.toHaveBeenCalled();
});

test("expanding a folded plain-text paste in a new chat keeps dollar signs literal", async () => {
  const view = await composer("new-task", "Before ");
  overflow();
  const text = "Cost $$5, $& and $` and $' with Guide";
  await paste(view.element, clipboard(text, ""));
  await expandPlainChip(view.host);
  expect(view.value()).toBe(`Before ${text}`);
});

test("Shift+Cmd/Ctrl+V bypasses HTML even if the browser includes it", async () => {
  state.enabled = true;
  const view = await composer();
  for (const modifier of ["metaKey", "ctrlKey"]) {
    await view.change("");
    await act(async () => view.element.dispatchEvent(new KeyboardEvent("keydown", { key: "V", [modifier]: true, shiftKey: true, bubbles: true })));
    await paste(view.element);
    expect(view.value()).toBe("Read Guide");
    await act(async () => view.element.dispatchEvent(new KeyboardEvent("keyup", { key: "V", bubbles: true })));
  }
  expect(notices.success).not.toHaveBeenCalled();
  await view.change("");
  await paste(view.element);
  expect(view.value()).toContain("[Guide](https://example.com/guide)");
});

test("browser rich links with an accompanying URI-list use the text path, not unsupported-file handling", async () => {
  state.enabled = true;
  const unsupported = vi.fn();
  const view = await composer("session", "", { onUnsupportedFileLinks: unsupported });
  const data = clipboard("Page title", '<a href="https://example.com/page">Page title</a>');
  data.setData("text/uri-list", "https://example.com/page");
  await paste(view.element, data);
  expect(view.value()).toBe("[Page title](https://example.com/page)");
  expect(unsupported).not.toHaveBeenCalled();
});

test("plain-only native Paste and Match Style payload never converts or announces links", async () => {
  state.enabled = true;
  const view = await composer();
  await paste(view.element, clipboard("Read Guide", ""));
  expect(view.value()).toBe("Read Guide");
  expect(notices.success).not.toHaveBeenCalled();
});

test("paste inside inline and fenced code stays literal", async () => {
  state.enabled = true;
  const view = await composer("session", "```ts\n");
  await paste(view.element);
  expect(view.value()).toBe("```ts\nRead Guide");
  await view.change("before `");
  await act(async () => view.editor.update(() => { $getRoot().selectEnd(); }, { discrete: true, tag: SKIP_DOM_SELECTION_TAG }));
  await paste(view.element);
  expect(view.value()).toBe("before `Read Guide");
  expect(notices.success).not.toHaveBeenCalled();
});

test("folded restored paste shows link count, preserves payload, and can revert without losing surrounding text", async () => {
  state.enabled = true;
  const view = await composer("session", "Before ");
  overflow();
  await paste(view.element);
  expect(view.value()).toMatch(/^Before \[pasted text .* · 1 lines · 1 links\]$/);
  const chip = view.host.querySelector("[data-pasted-expand-label]")?.parentElement;
  expect(chip?.textContent).toContain("1 line · 1 link");
  expect(notices.success).not.toHaveBeenCalled();
  await act(async () => { revert(); });
  await expandPlainChip(view.host);
  expect(view.value()).toBe("Before Read Guide");
  expect(view.host.querySelector("[data-pasted-expand-label]")).toBeNull();
});

for (const kind of ["session", "new-task"] satisfies ("session" | "new-task")[]) {
  test(`${kind}: folded-paste plain-text recovery treats dollar replacement patterns literally`, async () => {
    state.enabled = true;
    const view = await composer(kind, "Before ");
    overflow();
    const plain = "Cost $$5, $& and $` and $' with Guide";
    await paste(view.element, clipboard(plain, "Cost $$5, $& and $` and $' with <a href=\"https://example.com\">Guide</a>"));
    expect(view.host.textContent).toContain("1 line · 1 link");
    await act(async () => { revert(); });
    await expandPlainChip(view.host);
    expect(view.value()).toBe(`Before ${plain}`);
    expect(view.host.querySelector("[data-pasted-expand-label]")).toBeNull();
  });
}

test("short prose with long restored destinations is measured before URL expansion", async () => {
  state.enabled = true;
  const view = await composer();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 480, 60));
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return (this.textContent?.length ?? 0) > 200 ? 400 : 24; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(60);
  const url = `https://example.com/${"a".repeat(500)}`;
  await paste(view.element, clipboard("Guide", `<a href="${url}">Guide</a>`));
  expect(view.value()).toBe(`[Guide](${url})`);
  expect(view.host.querySelector("[data-pasted-expand-label]")).toBeNull();
});

test("new-task folded paste shows link count and reverts just its chip", async () => {
  state.enabled = true;
  const view = await composer("new-task", "Before ");
  overflow();
  await paste(view.element);
  expect(view.host.textContent).toContain("1 line · 1 link");
  await act(async () => { revert(); });
  await expandPlainChip(view.host);
  expect(view.value()).toBe("Before Read Guide");
  expect(view.host.querySelector("[data-pasted-expand-label]")).toBeNull();
});

test("editing after a folded paste resumes normal Undo instead of invoking plain-text recovery", async () => {
  state.enabled = true;
  const view = await composer();
  overflow();
  await paste(view.element);
  const rich = view.value();
  await view.change("new work");
  await act(async () => { revert(); });
  expect(view.value()).toBe(rich);
  expect(view.host.textContent).toContain("1 line · 1 link");
});

test("Office RTF plus companion PNG uses text only when enabled; image-only copies still attach", async () => {
  state.enabled = true;
  const attach = vi.fn();
  const view = await composer("session", "", { onAttachFiles: attach });
  const office = clipboard();
  office.setData("text/rtf", "{\\rtf1 Read Guide}");
  office.items.add(new File(["png"], "render.png", { type: "image/png" }));
  await paste(view.element, office);
  expect(view.value()).toBe("Read [Guide](https://example.com/guide)");
  expect(attach).not.toHaveBeenCalled();
  const image = new DataTransfer();
  image.items.add(new File(["png"], "photo.png", { type: "image/png" }));
  await paste(view.element, image);
  expect(attach).toHaveBeenCalledTimes(1);
});

test("flag off: Office companion image still follows the original attachment-first path", async () => {
  const attach = vi.fn();
  const view = await composer("session", "", { onAttachFiles: attach });
  const office = clipboard();
  office.setData("text/rtf", "{\\rtf1 Read Guide}");
  office.items.add(new File(["png"], "render.png", { type: "image/png" }));
  await paste(view.element, office);
  expect(attach).toHaveBeenCalledTimes(1);
  expect(view.value()).toBe("Read Guide");
  expect(notices.success).not.toHaveBeenCalled();
});

for (const kind of ["session", "new-task"] satisfies ("session" | "new-task")[]) {
  for (const folded of [false, true]) {
    test(`${kind}: ${folded ? "folded" : "inline"} linked paste has two native Undo steps and faithful Redo`, async () => {
      state.enabled = true;
      const before = "Before replace After";
      const plain = "Cost $$5, $& and $` and $' with Guide";
      const view = await composer(kind, before);
      if (folded) overflow();
      const node = document.createTreeWalker(view.element, NodeFilter.SHOW_TEXT).nextNode();
      if (!(node instanceof Text)) throw new Error("Missing selection text");
      await act(async () => {
        const range = document.createRange();
        range.setStart(node, 7);
        range.setEnd(node, 14);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        view.element.dispatchEvent(new ClipboardEvent("paste", {
          clipboardData: clipboard(plain, "Cost $$5, $& and $` and $' with <a href=\"https://example.com\">Guide</a>"),
          bubbles: true, cancelable: true,
        }));
      });
      const rich = view.value();
      if (folded) {
        expect(rich).toMatch(/^Before \[pasted text .* · 1 lines · 1 links\] After$/);
        expect(view.host.textContent).toContain("1 line · 1 link");
      } else {
        expect(rich).toBe(`Before ${plain.replace("Guide", "[Guide](https://example.com)")} After`);
      }
      expect(notices.success).not.toHaveBeenCalled();
      await act(async () => { revert(); });
      const recovered = view.value();
      if (folded) {
        expect(recovered).toMatch(/^Before \[pasted text .* · 1 lines\] After$/);
        expect(view.host.querySelector("[data-pasted-expand-label]")?.parentElement?.textContent).not.toContain("link");
      } else {
        expect(recovered).toBe(`Before ${plain} After`);
      }
      await act(async () => { revert(); });
      expect(view.value()).toBe(before);
      expect(view.host.querySelector("[data-pasted-expand-label]")).toBeNull();
      const selection = view.editor.getEditorState().read(() => $getSelection()?.getTextContent());
      expect(selection).toBe("replace");
      await act(async () => { view.editor.dispatchCommand(REDO_COMMAND, undefined); });
      expect(view.value()).toBe(recovered);
      await act(async () => { view.editor.dispatchCommand(REDO_COMMAND, undefined); });
      expect(view.value()).toBe(rich);
      await act(async () => { revert(); });
      expect(view.value()).toBe(recovered);
      if (folded) {
        await expandPlainChip(view.host);
        expect(view.value()).toBe(`Before ${plain} After`);
      }
      expect(notices.success).not.toHaveBeenCalled();
    });
  }
}

for (const kind of ["session", "new-task"] satisfies ("session" | "new-task")[]) {
  test(`${kind}: an ordinary paste keeps one-step native Undo when no links were restored`, async () => {
    state.enabled = true;
    const view = await composer(kind, "Before ");
    await paste(view.element, clipboard("plain text", ""));
    expect(view.value()).toBe("Before plain text");
    await act(async () => { revert(); });
    expect(view.value()).toBe("Before ");
    expect(notices.success).not.toHaveBeenCalled();
  });
  test(`${kind}: typing after a folded linked paste uses normal history and preserves chip payload on Redo`, async () => {
    state.enabled = true;
    const view = await composer(kind, "Before ");
    overflow();
    await paste(view.element);
    const rich = view.value();
    await act(async () => view.editor.update(() => { $getRoot().selectEnd().insertText(" typed"); }, { discrete: true }));
    expect(view.value()).toBe(`${rich} typed`);
    await act(async () => { revert(); });
    expect(view.value()).toBe(rich);
    expect(view.host.textContent).toContain("1 line · 1 link");
    await act(async () => { revert(); });
    expect(view.value()).toBe("Before ");
    await act(async () => { view.editor.dispatchCommand(REDO_COMMAND, undefined); });
    expect(view.value()).toBe(rich);
    await act(async () => view.host.querySelector<HTMLButtonElement>("[data-pasted-expand-label]")?.click());
    expect(view.value()).toBe("Before Read [Guide](https://example.com/guide)");
    expect(notices.success).not.toHaveBeenCalled();
  });
}

for (const kind of ["session", "new-task"] satisfies ("session" | "new-task")[]) {
  test(`${kind}: sending after first folded Undo preserves literal dollar payloads and resolved text`, async () => {
    state.enabled = true;
    const plain = "Cost $$5, $& and $` and $' with Guide";
    const view = await composer(kind, "Before ");
    overflow();
    await paste(view.element, clipboard(plain, "Cost $$5, $& and $` and $' with <a href=\"https://example.com\">Guide</a>"));
    await act(async () => { revert(); });
    expect(view.host.querySelector("[data-pasted-expand-label]")?.parentElement?.textContent).not.toContain("link");
    await act(async () => { view.editor.dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent("keydown", { key: "Enter" })); });
    expect(view.submitted).toEqual([`Before ${plain}`]);
    expect(view.submitted[0]).not.toContain("[pasted text");
  });
}

test("literal resolution is limited to editor-owned chips; legacy replacement behavior is unchanged", () => {
  const plain = "Cost $$5, $& and $` and $'";
  const legacy = createPastedTextChip(plain);
  const legacyToken = `[pasted text ${legacy.label}]`;
  expect(legacy.literal).toBeUndefined();
  expect(resolvePastedTextPlaceholders(`Before ${legacyToken} After`, [legacy])).toBe(`Before ${legacyToken} After`.replace(legacyToken, plain));
  for (const links of [0, 1]) {
    const literal = createPastedTextChip(plain, links, { editorOwnsDraft: true });
    const token = `[pasted text ${literal.label}]`;
    expect(literal.literal).toBe(true);
    expect(resolvePastedTextPlaceholders(`Before ${token} After`, [literal])).toBe(`Before ${plain} After`);
  }
});

async function message(text: string, highlightQuery = "", pasted = false) {
  const messages: UIMessage[] = [{ id: "user_fixture", role: "user", parts: [{ type: "text", text, ...(pasted ? { providerMetadata: { opencode: { pastedText: true } } } : {}) }] }];
  const edit = vi.fn();
  const host = await mount(createElement(MessageListProvider, {
    workspaceId: "workspace_fixture", sessionId: "session_fixture", showThinking: false, highlightQuery, userLinkParser: state.enabled ? parseUserMarkdownLinks : undefined,
    developerMode: false, displaySuggestions: false, providerConnectedCount: 0,
    dispatchAction: noop, setPrompt: noop, onRevertToUserMessage: noop, onEditUserMessage: edit,
    onMcpReconnect: asyncEmpty, onMcpReopenAuthorization: asyncEmpty,
    children: createElement(MessageList, { messages, status: "ready" }),
  }));
  return { host, edit, source: messages[0].parts[0] };
}

test("flag off: user bubbles retain literal Markdown around existing bare-URL anchors", async () => {
  const { host } = await message("Read [Guide](https://example.com/guide) and https://example.org/plain");
  const bubble = host.querySelector("[data-message-role='user']");
  expect(bubble?.textContent).toContain("Read [Guide](https://example.com/guide)");
  expect(bubble?.querySelector('a[href="https://example.com/guide"]')?.textContent).toBe("https://example.com/guide");
  expect(bubble?.querySelector('a[title="https://example.com/guide"]')).toBeNull();
});

test("flag on: user bubbles display clickable labels with favicons, URL titles and search marks, without mutating message text", async () => {
  state.enabled = true;
  const text = "Read [A \\[Guide\\]](https://example.com/a%28b%29) and [Email](mailto:help@example.com), https://example.org/plain";
  const { host, source, edit } = await message(text, "guide");
  const link = host.querySelector('a[href="https://example.com/a%28b%29"]');
  expect(link?.textContent).toBe("A [Guide]");
  expect(link?.getAttribute("title")).toBe("https://example.com/a%28b%29");
  expect(link?.querySelector('img[aria-hidden="true"]')).not.toBeNull();
  expect(link?.querySelector('mark[data-search-highlight="true"]')?.textContent).toBe("Guide");
  expect(host.querySelector('a[href="mailto:help@example.com"]')?.textContent).toBe("Email");
  expect(host.querySelector('a[href="https://example.org/plain"]')).not.toBeNull();
  expect(host.textContent).not.toContain("](https://example.com/a%28b%29)");
  expect(source).toEqual({ type: "text", text });
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')?.click());
  expect(copy).toHaveBeenCalledWith(text);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  expect(edit.mock.lastCall?.[1]).toBe(text);
  expect(edit.mock.lastCall?.[2].text).toBe(text);
});

test("flag on: expanded sent paste chips render link labels and keep copy faithful", async () => {
  state.enabled = true;
  const text = "Read [Guide](https://example.com/guide)";
  const { host } = await message(text, "guide", true);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show pasted text"]')?.click());
  const preview = host.querySelector("[data-pasted-text-preview]");
  expect(preview?.querySelector('a[href="https://example.com/guide"]')?.textContent).toBe("Guide");
  expect(preview?.querySelector('mark[data-search-highlight="true"]')?.textContent).toBe("Guide");
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const button = [...host.querySelectorAll<HTMLButtonElement>("[data-pasted-text-preview] button")].find((item) => item.textContent?.includes("Copy"));
  if (!button) throw new Error("Missing pasted-text copy button");
  await act(async () => button.click());
  expect(copy).toHaveBeenCalledWith(text);
});

test("flag off: expanded sent paste chips keep their literal preview", async () => {
  const text = "Read [Guide](https://example.com/guide)";
  const { host } = await message(text, "", true);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show pasted text"]')?.click());
  const preview = host.querySelector("[data-pasted-text-preview]");
  expect(preview?.textContent).toContain(text);
  expect(preview?.querySelector("a")).toBeNull();
});

test("user Markdown rendering excludes unsafe destinations and leaves code literal", async () => {
  state.enabled = true;
  const { host } = await message("[Unsafe](javascript:alert) `literal [Code](https://example.com/code)` [Good](https://example.com/good)");
  expect(host.querySelector('a[href^="javascript:"]')).toBeNull();
  expect(host.querySelector('a[href="https://example.com/code"]')?.textContent).toBe("https://example.com/code");
  expect(host.querySelector('a[href="https://example.com/good"]')?.textContent).toBe("Good");
});
