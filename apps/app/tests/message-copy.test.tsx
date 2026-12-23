/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import type { UIMessage } from "ai";
import { copyMessage, serializeRenderedMessage, type MessageCopyRequest } from "../src/react-app/domains/session/surface/message-clipboard";
import { copyAssistantProseSelection } from "../src/react-app/domains/session/surface/assistant-prose-clipboard";
import { dispatchMenuAction, serializeMenuActions } from "../src/components/ui/action-menu-model";

const ownedDom = !GlobalRegistrator.isRegistered;
let createRoot: typeof import("react-dom/client")["createRoot"];
let actions: typeof import("../src/react-app/domains/session/surface/message-copy-actions");
let tooltip: typeof import("../src/components/ui/tooltip");
let platformModule: typeof import("../src/react-app/kernel/platform");
let providerModule: typeof import("../src/components/chat/message-list-provider");
let listModule: typeof import("../src/components/chat/message-list");
let root: Root | undefined;
let host: HTMLElement;
let originalClipboard: PropertyDescriptor | undefined;
let originalItem: PropertyDescriptor | undefined;
const writes: Array<Record<string, Blob>> = [];
const plainWrites: string[] = [];
class TestClipboardItem {
  constructor(public data: Record<string, Blob>) { writes.push(data); }
}
let write = mock(async (_items: ClipboardItem[]) => {});
let writeText = mock(async (text: string) => { plainWrites.push(text); });

beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  createRoot = (await import("react-dom/client")).createRoot;
  actions = await import("../src/react-app/domains/session/surface/message-copy-actions");
  tooltip = await import("../src/components/ui/tooltip");
  platformModule = await import("../src/react-app/kernel/platform");
  providerModule = await import("../src/components/chat/message-list-provider");
  listModule = await import("../src/components/chat/message-list");
});
beforeEach(() => {
  writes.length = 0; plainWrites.length = 0;
  write = mock(async (_items: ClipboardItem[]) => {});
  writeText = mock(async (text: string) => { plainWrites.push(text); });
  originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  originalItem = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
  Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: TestClipboardItem });
  host = document.createElement("div"); document.body.append(host);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount()); root = undefined;
  document.getSelection()?.removeAllRanges(); document.body.replaceChildren();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard); else Reflect.deleteProperty(navigator, "clipboard");
  if (originalItem) Object.defineProperty(globalThis, "ClipboardItem", originalItem); else Reflect.deleteProperty(globalThis, "ClipboardItem");
});
afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

function request(html = "<p>Hello <em>world</em></p><ul><li>One</li></ul><p>Expected: gap</p>"): MessageCopyRequest {
  const element = document.createElement("div"); element.innerHTML = html; host.append(element);
  const markdown = "Hello *world*\n\n- One\n\nExpected: gap";
  return { markdown, source: markdown, enabled: true, getProse: () => [{ element, source: markdown }] };
}
async function payload() {
  const data = writes.at(-1)!;
  return { html: await data["text/html"].text(), text: await data["text/plain"].text() };
}
async function mount(req: MessageCopyRequest, onPortableCopy?: () => void) {
  root = createRoot(host.appendChild(document.createElement("div")));
  const { MessageCopyButton } = actions; const { TooltipProvider } = tooltip;
  await act(async () => root?.render(<TooltipProvider><MessageCopyButton request={req} onPortableCopy={onPortableCopy} /></TooltipProvider>));
}
async function clickCopy(scope: ParentNode = host) {
  await act(async () => { scope.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click(); });
}

async function mountMessageList(options: {
  messages: UIMessage[];
  enabled: boolean;
  onPortableCopy?: () => void;
  highlightQuery?: string;
  showThinking?: boolean;
}) {
  if (!root) root = createRoot(host);
  const { PlatformProvider, createDefaultPlatform } = platformModule;
  const { MessageListProvider } = providerModule;
  const { MessageList } = listModule;
  const adapter = actions.createPortableReplyCopyAdapter({
    enabled: options.enabled,
    onPortableCopy: options.onPortableCopy,
  });
  await act(async () => root?.render(createElement(PlatformProvider, {
    value: createDefaultPlatform(),
    children: createElement(MessageListProvider, {
      workspaceId: "workspace_fixture",
      sessionId: "session_fixture",
      showThinking: options.showThinking ?? true,
      highlightQuery: options.highlightQuery,
      developerMode: false,
      displaySuggestions: false,
      providerConnectedCount: 0,
      portableReplyCopy: adapter,
      dispatchAction: () => {},
      setPrompt: () => {},
      onRevertToUserMessage: () => {},
      onForkAtMessage: () => {},
      onEditUserMessage: () => {},
      onMcpReconnect: async () => {},
      onMcpReopenAuthorization: async () => {},
      children: createElement(MessageList, { messages: options.messages, status: "ready", activityStatus: "idle" }),
    }),
  })));
}

describe("message Copy", () => {
  test("flag on writes both Blob flavors using the existing serializer", async () => {
    const r = request(); expect(await copyMessage(r)).toBe("rich");
    expect(write).toHaveBeenCalledTimes(1); expect(write.mock.calls[0]?.[0]).toHaveLength(1);
    expect(writeText).not.toHaveBeenCalled();
    expect(writes[0]?.["text/html"].type).toBe("text/html"); expect(writes[0]?.["text/plain"].type).toBe("text/plain");
    expect(await payload()).toEqual({ html: "<p>Hello <em>world</em></p><ul><li>One</li></ul><p>Expected: gap</p>", text: "Hello world\n\n• One\n\nExpected: gap" });
  });
  test("rich button route preserves semantic headings, quotes and rules without presentation padding", async () => {
    const r = request("<h3>Heading</h3><blockquote><p>Quote <em>word</em></p></blockquote><hr><p>After</p>");
    expect(await copyMessage(r)).toBe("rich");
    expect(await payload()).toEqual({ html: "<h3>Heading</h3><blockquote><p>Quote <em>word</em></p></blockquote><hr><p>After</p>", text: "Heading\n\n> Quote word\n\n---\n\nAfter" });
    expect((await payload()).html).not.toMatch(/style=|class=|<p><br><\/p>/);
  });
  test("flag off writes exact legacy Markdown without reading DOM or rich APIs", async () => {
    const r = request(); r.enabled = false; r.markdown = "  **exact**\n\n[source](file:///tmp/a)\n"; r.getProse = () => { throw Error("must not inspect"); };
    expect(await copyMessage(r)).toBe("markdown"); expect(plainWrites).toEqual([r.markdown]); expect(write).not.toHaveBeenCalled();
  });
  test.each([
    "serializer null (katex)",
    "serializer null (mermaid)",
    "missing element",
    "unmounted element",
    "missing ClipboardItem",
    "missing write",
    "constructor throws",
    "write rejects",
    "DOM lookup throws",
    "partial source",
  ])("fallback writes exact Markdown: %s", async (reason) => {
    const r = request();
    if (reason === "serializer null (katex)") r.getProse!()[0]!.element.innerHTML = '<p><span class="katex">math</span></p>';
    if (reason === "serializer null (mermaid)") r.getProse!()[0]!.element.innerHTML = '<div data-openwork-mermaid=""><pre><code>graph TD; A-->B</code></pre></div>';
    if (reason === "missing element") r.getProse = () => [];
    if (reason === "unmounted element") r.getProse!()[0]!.element.remove();
    if (reason === "missing ClipboardItem") Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: undefined });
    if (reason === "missing write") Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    if (reason === "constructor throws") Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: class { constructor() { throw Error("format rejected"); } } });
    if (reason === "write rejects") write.mockRejectedValue(new Error("denied"));
    if (reason === "DOM lookup throws") r.getProse = () => { throw Error("unmounted"); };
    if (reason === "partial source") r.source += " Missing second message";
    expect(await copyMessage(r)).toBe("markdown"); expect(plainWrites).toEqual([r.markdown]);
  });
  test("different panes cannot be combined; source completeness prevents partial replies", () => {
    const r = request(); const elements = r.getProse!();
    expect(serializeRenderedMessage(elements, r.source + "other pane")).toBeNull();
    expect(serializeRenderedMessage([], r.source)).toBeNull();
  });
  test("a whole reply copies in DOM order, not ref registration order", async () => {
    const r = request("<p>First</p>"); const first = r.getProse!()[0]!.element;
    const last = document.createElement("div"); last.innerHTML = "<p>Last</p>"; host.append(last);
    r.source = "FirstLast"; r.getProse = () => [{ element: last, source: "Last" }, { element: first, source: "First" }];
    expect(await copyMessage(r)).toBe("rich"); expect((await payload()).text).toBe("First\n\nLast");
  });
  test.each([false, true])("real React button gates clipboard route and telemetry: enabled=%s", async (enabled) => {
    const r = request(); r.enabled = enabled; const recorded = mock(() => {});
    await mount(r, recorded);
    const button = host.querySelector('[aria-label="Copy message"]')!;
    expect(button.querySelector("svg.lucide-copy")).not.toBeNull();
    expect(button.textContent).toBe("");
    await clickCopy();
    expect(write).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(plainWrites).toEqual(enabled ? [] : [r.markdown]);
    expect(recorded).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(button.querySelector("svg.lucide-check")).not.toBeNull();
    expect(button.textContent).toBe("");
  });
  test("real button falls back cleanly and skips rich telemetry when rendered DOM disappears or ClipboardItem rejects", async () => {
    const recorded = mock(() => {});
    const r = request(); await mount(r, recorded); r.getProse!()[0]!.element.remove(); await clickCopy();
    expect(plainWrites).toEqual([r.markdown]); expect(write).not.toHaveBeenCalled(); expect(recorded).not.toHaveBeenCalled();
  });
  test("even Markdown failure preserves quiet button behavior", async () => {
    const r = request(); r.enabled = false; writeText.mockRejectedValue(new Error("denied")); await mount(r); await clickCopy();
    expect(writeText).toHaveBeenCalledTimes(1);
  });
});

describe("message menus", () => {
  test("message menu exposes only the existing Copy action", () => {
    expect(serializeMenuActions(actions.messageCopyActions(request())).map((item) => item.type === "item" ? item.label : "")).toEqual(["Copy"]);
  });
  test("Copy menu uses the rich route when enabled", async () => {
    const r = request(); const recorded = mock(() => {});
    const menu = actions.messageCopyActions(r, recorded);
    expect(await dispatchMenuAction(menu, "copy")).toBe(true); expect(write).toHaveBeenCalledTimes(1);
    expect(plainWrites).toEqual([]); expect(recorded).toHaveBeenCalledTimes(1);
  });
  test("enabled menu waits for dismissal before reading the aria-hidden background reply", async () => {
    const r = request(); host.setAttribute("aria-hidden", "true");
    const selected = dispatchMenuAction(actions.messageCopyActions(r), "copy");
    expect(write).not.toHaveBeenCalled(); expect(writeText).not.toHaveBeenCalled();
    host.removeAttribute("aria-hidden");
    expect(await selected).toBe(true); expect(write).toHaveBeenCalledTimes(1); expect(writeText).not.toHaveBeenCalled();
  });
  test("off menu Copy keeps the exact Markdown source", async () => {
    const r = request(); r.enabled = false; r.markdown = " **source**\n\n- exact\n";
    expect(await dispatchMenuAction(actions.messageCopyActions(r), "copy")).toBe(true); expect(plainWrites).toEqual([r.markdown]);
  });
});

describe("committed rendered source and stable registration", () => {
  test("held selection through streaming completion cannot approve stale partial DOM", async () => {
    const { MessageContent } = await import("../src/components/ui/message");
    const registry = new Map<HTMLElement, string>();
    const committed = (element: HTMLElement, source: string) => { registry.set(element, source); return () => { registry.delete(element); }; };
    root = createRoot(host);
    await act(async () => root?.render(<MessageContent markdown isStreaming onRenderedMarkdown={committed}>First</MessageContent>));
    expect(host.textContent).toBe("First");
    const node = document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange(); range.setStart(node, 0); range.setEnd(node, 5); document.getSelection()!.addRange(range);
    await act(async () => root?.render(<MessageContent markdown isStreaming={false} onRenderedMarkdown={committed}>First and completed</MessageContent>));
    expect(host.textContent).toBe("First"); expect([...registry.values()]).toEqual(["First"]);
    const r: MessageCopyRequest = { markdown: "First and completed", source: "First and completed", enabled: true, getProse: () => [...registry].map(([element, source]) => ({ element, source })) };
    expect(await copyMessage(r)).toBe("markdown"); expect(plainWrites).toEqual(["First and completed"]);
    await act(async () => { document.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event("selectionchange")); });
    expect(host.textContent).toBe("First and completed"); expect([...registry.values()]).toEqual(["First and completed"]);
    expect(await copyMessage(r)).toBe("rich"); expect((await payload()).text).toBe("First and completed");
    await act(async () => root?.unmount()); root = undefined; expect(registry.size).toBe(0);
  });

  test("stable onRenderedMarkdown does not churn across unrelated re-renders", async () => {
    const { MessageContent } = await import("../src/components/ui/message");
    const registrations: string[] = [];
    const cleanups: string[] = [];
    const committed = (element: HTMLElement, source: string) => {
      registrations.push(source);
      return () => { cleanups.push(source); };
    };
    root = createRoot(host);
    await act(async () => root?.render(<MessageContent markdown highlightQuery="" onRenderedMarkdown={committed}>Stable reply</MessageContent>));
    expect(registrations).toEqual(["Stable reply"]);
    expect(cleanups).toEqual([]);
    await act(async () => root?.render(<MessageContent markdown highlightQuery="reply" onRenderedMarkdown={committed}>Stable reply</MessageContent>));
    await act(async () => root?.render(<MessageContent markdown highlightQuery="" onRenderedMarkdown={committed}>Stable reply</MessageContent>));
    expect(registrations).toEqual(["Stable reply"]);
    expect(cleanups).toEqual([]);
    await act(async () => root?.unmount()); root = undefined;
    expect(cleanups).toEqual(["Stable reply"]);
  });
});

describe("MessageList integration: text -> tool -> text, computerHistory, and Cmd+C parity", () => {
  test("Copy button takes rich path on text -> tool -> text reply and matches Cmd+C byte-for-byte", async () => {
    const recorded = mock(() => {});
    const messages: UIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Summarize status." }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "### Summary\n\nChecking the files first." }] },
      {
        id: "a2",
        role: "assistant",
        parts: [{
          type: "dynamic-tool",
          toolName: "read",
          toolCallId: "t1",
          state: "output-available",
          input: { path: "notes.md" },
          output: "ok",
        }],
      },
      { id: "a3", role: "assistant", parts: [{ type: "text", text: "Checklist:\n\n- Item one\n\n- Item two\n\n**Expected:** done." }] },
    ];
    await mountMessageList({ messages, enabled: true, onPortableCopy: recorded });

    const replyGroup = host.querySelector<HTMLElement>(".group\\/message-group")!;
    const range = document.createRange();
    range.selectNodeContents(replyGroup);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    const cmdC = new Map<string, string>();
    const copyEv = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copyEv, "clipboardData", { value: { setData: (format: string, value: string) => cmdC.set(format, value) } });
    replyGroup.querySelector("[data-assistant-reply-prose] p")!.dispatchEvent(copyEv);
    expect(copyEv.defaultPrevented).toBe(true);
    expect(recorded).toHaveBeenCalledTimes(1);

    document.getSelection()!.removeAllRanges();
    const replyActions = host.querySelector('[data-testid="reply-actions"]')!;
    await clickCopy(replyActions);
    expect(write).toHaveBeenCalledTimes(1);
    expect(plainWrites).toEqual([]);
    expect(recorded).toHaveBeenCalledTimes(2);
    expect(await payload()).toEqual({ html: cmdC.get("text/html")!, text: cmdC.get("text/plain")! });
    expect((await payload()).html).toBe("<p>Summary</p><p>Checking the files first.</p><p>Checklist:</p><ul><li>Item one</li><li>Item two</li></ul><p><strong>Expected:</strong> done.</p>");
    expect((await payload()).text).toBe("Summary\n\nChecking the files first.\n\nChecklist:\n\n• Item one\n• Item two\n\nExpected: done.");
  });

  test("Copy button takes rich path on a reply with computerHistory parts and matches Cmd+C", async () => {
    const recorded = mock(() => {});
    const messages: UIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Check the app." }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolName: "computer_open",
            toolCallId: "comp-1",
            state: "output-available",
            input: { app_id: "Notes", purpose: "Check draft" },
            output: { ok: true, session_id: "s1", app_name: "Notes" },
          },
          {
            type: "file",
            mediaType: "image/png",
            url: "data:image/png;base64,iVBORw0KGgo=",
            providerMetadata: { openwork: { toolCallId: "comp-1" } },
          },
          { type: "text", text: "Updated the note.\n\n- Verified heading\n\n- Checked spacing" },
        ],
      },
    ];
    await mountMessageList({ messages, enabled: true, onPortableCopy: recorded });

    const replyGroup = host.querySelector<HTMLElement>(".group\\/message-group")!;
    const replyActions = host.querySelector('[data-testid="reply-actions"]')!;
    await clickCopy(replyActions);
    expect(write).toHaveBeenCalledTimes(1);
    expect(plainWrites).toEqual([]);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await payload()).toEqual({
      html: "<p>Updated the note.</p><ul><li>Verified heading</li><li>Checked spacing</li></ul>",
      text: "Updated the note.\n\n• Verified heading\n• Checked spacing",
    });

    const proseNode = replyGroup.querySelector<HTMLElement>("[data-assistant-reply-prose]")!;
    const range = document.createRange();
    range.selectNodeContents(proseNode);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    const cmdC = new Map<string, string>();
    const copyEv = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copyEv, "clipboardData", { value: { setData: (format: string, value: string) => cmdC.set(format, value) } });
    proseNode.querySelector("p")!.dispatchEvent(copyEv);
    expect(copyEv.defaultPrevented).toBe(true);
    expect(await payload()).toEqual({ html: cmdC.get("text/html")!, text: cmdC.get("text/plain")! });
  });

  test("MessageList re-renders preserve registered prose and still copy richly without churn", async () => {
    const messages: UIMessage[] = [
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "First paragraph.\n\nSecond paragraph." }] },
    ];
    await mountMessageList({ messages, enabled: true, highlightQuery: "" });
    await mountMessageList({ messages, enabled: true, highlightQuery: "First" });
    await mountMessageList({ messages, enabled: true, highlightQuery: "" });
    const replyActions = host.querySelector('[data-testid="reply-actions"]')!;
    await clickCopy(replyActions);
    expect(write).toHaveBeenCalledTimes(1);
    expect(plainWrites).toEqual([]);
    expect(await payload()).toEqual({
      html: "<p>First paragraph.</p><p>Second paragraph.</p>",
      text: "First paragraph.\n\nSecond paragraph.",
    });
  });

  test("whitespace-only text parts between tools do not cause spurious Markdown fallback", async () => {
    const messages: UIMessage[] = [
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "First part." }] },
      { id: "a2", role: "assistant", parts: [{ type: "text", text: "   \n  " }] },
      { id: "a3", role: "assistant", parts: [{ type: "text", text: "Second part." }] },
    ];
    await mountMessageList({ messages, enabled: true });
    const replyActions = host.querySelector('[data-testid="reply-actions"]')!;
    await clickCopy(replyActions);
    expect(write).toHaveBeenCalledTimes(1);
    expect(plainWrites).toEqual([]);
    expect(await payload()).toEqual({
      html: "<p>First part.</p><p>Second part.</p>",
      text: "First part.\n\nSecond part.",
    });
  });

  test("flag off in MessageList writes exact Markdown and never invokes rich write", async () => {
    const recorded = mock(() => {});
    const messages: UIMessage[] = [
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "**Bold** reply" }] },
    ];
    await mountMessageList({ messages, enabled: false, onPortableCopy: recorded });
    const replyActions = host.querySelector('[data-testid="reply-actions"]')!;
    await clickCopy(replyActions);
    expect(write).not.toHaveBeenCalled();
    expect(plainWrites).toEqual(["**Bold** reply"]);
    expect(recorded).not.toHaveBeenCalled();
  });
});

describe("whole-reply Cmd+C / button parity", () => {
  test.each(["separate messages", "expanded split steps/answer"])("reply listener bridges physical message roots: %s", async (scenario) => {
    root = createRoot(host); const groups: HTMLElement[] = [];
    await act(async () => root?.render(<div data-reply="" onCopy={(event) => { copyAssistantProseSelection(event.nativeEvent, event.currentTarget, true, true, groups); }}>
      <div data-message-id={scenario === "separate messages" ? "msg-1" : "msg-1:steps"} onCopy={(event) => { copyAssistantProseSelection(event.nativeEvent, event.currentTarget, true, true); }}><div data-assistant-reply-prose><p>First <em>answer</em></p></div></div>
      <section>Activity outside both physical messages</section>
      <div data-message-id={scenario === "separate messages" ? "msg-2" : "msg-1"} onCopy={(event) => { copyAssistantProseSelection(event.nativeEvent, event.currentTarget, true, true); }}><div data-assistant-reply-prose><p>Last <a href="https://example.com">link</a></p></div></div>
    </div>));
    groups.push(...host.querySelectorAll<HTMLElement>("[data-assistant-reply-prose]"));
    const first = groups[0]!.querySelector("p")!.firstChild!; const last = groups[1]!.querySelector("a")!.firstChild!;
    const range = document.createRange(); range.setStart(first, 0); range.setEnd(last, 4); document.getSelection()!.addRange(range);
    const data = new Map<string, string>(); const event = new Event("copy", { bubbles: true, cancelable: true }); Object.defineProperty(event, "clipboardData", { value: { setData: (format: string, value: string) => data.set(format, value) } });
    groups[0]!.querySelector("p")!.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    expect(data.get("text/plain")).toBe("First answer\n\nLast link (https://example.com)");
    const r: MessageCopyRequest = { markdown: "First *answer*Last [link](https://example.com)", source: "First *answer*Last [link](https://example.com)", enabled: true, getProse: () => [{ element: groups[0]!, source: "First *answer*" }, { element: groups[1]!, source: "Last [link](https://example.com)" }] };
    await copyMessage(r); expect(await payload()).toEqual({ html: data.get("text/html")!, text: data.get("text/plain")! });
    const outside = document.createElement("p"); outside.textContent = "Other reply"; document.body.append(outside); range.setEnd(outside.firstChild!, 3); document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
    const native = new Event("copy", { bubbles: true, cancelable: true }); Object.defineProperty(native, "clipboardData", { value: { setData: () => { throw Error("must remain native"); } } }); groups[0]!.querySelector("p")!.dispatchEvent(native); expect(native.defaultPrevented).toBe(false);
  });
  test("both clipboard formats are byte-identical across prose -> tool -> prose", async () => {
    const message = document.createElement("div"); host.append(message);
    message.innerHTML = '<div data-assistant-reply-prose><h3>Subject</h3><p>Intro <em>italic</em> <a href="https://example.com">link</a>.</p></div><section>Tool output is not prose</section><div data-assistant-reply-prose><ul><li>One</li><li>Two</li></ul><p><strong>Expected:</strong> gap</p></div>';
    const groups = [...message.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e.hasAttribute("data-assistant-reply-prose"));
    const markdown = "### Subject\n\nIntro *italic* [link](https://example.com).\n\n- One\n- Two\n\n**Expected:** gap";
    const r: MessageCopyRequest = { markdown, source: markdown, enabled: true, getProse: () => groups.map((element, i) => ({ element, source: i === 0 ? markdown : "" })) };
    const range = document.createRange(); range.selectNodeContents(message); document.getSelection()!.addRange(range);
    const selected = new Map<string, string>(); let cancelled = false;
    expect(copyAssistantProseSelection({ target: groups[0]!, defaultPrevented: false, clipboardData: { setData: (format, data) => { selected.set(format, data); } }, preventDefault: () => { cancelled = true; } }, message, true, true)).toBe(true);
    expect(cancelled).toBe(true);
    await mount(r); await clickCopy();
    expect(await payload()).toEqual({ html: selected.get("text/html")!, text: selected.get("text/plain")! });
    expect((await payload()).text).not.toContain("Tool output");
  });
});
