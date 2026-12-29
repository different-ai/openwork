/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import type { DynamicToolUIPart } from "ai";
import { readHighlightedMarkdownHtml, renderHighlightedMarkdownHtml } from "../src/components/markdown/markdown-primitive";
import { codeModeToolCalls } from "../src/lib/code-mode-tools";
import { withSideChatActivity } from "../src/react-app/domains/session/sidebar/side-chat-status";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { recentConversations, useWarmRecentConversations } from "../src/react-app/domains/session/surface/use-warm-recent-conversations";
import { memoWithLatestHandlers } from "../src/react-app/infra/latest-functions";
import { useQueryCacheArrayState } from "../src/react-app/infra/query-cache-state";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  getReactQueryClient().clear();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

test("subagents with nothing pending do not redraw the chat, and a real request still does", async () => {
  const keys = Array.from({ length: 400 }, (_, index) => ["react-session-permissions", "workspace", `child-${index}`]);
  const fallback: string[] = [];
  let renders = 0;
  function Chat() {
    renders += 1;
    return <span>{useQueryCacheArrayState<string>(keys, fallback).join(",")}</span>;
  }
  await act(async () => root.render(<Chat />));
  for (const key of keys) await act(async () => { getReactQueryClient().setQueryData(key, []); });
  expect(renders).toBe(1);
  await act(async () => { getReactQueryClient().setQueryData(keys[399], ["approve deploy"]); });
  expect(host.textContent).toBe("approve deploy");
  await act(async () => { getReactQueryClient().setQueryData(keys[399], []); });
  expect(host.textContent).toBe("");
});

test("an empty request list creates no activity record, and clears an existing one", () => {
  const { replaceWaitingRequests, setWaitingRequest } = useSessionActivityStore.getState();
  const before = useSessionActivityStore.getState();
  replaceWaitingRequests("workspace", "never-active", "permission", []);
  expect(useSessionActivityStore.getState()).toBe(before);
  setWaitingRequest("workspace", "blocked", "permission", "request", true);
  replaceWaitingRequests("workspace", "blocked", "permission", []);
  expect(useSessionActivityStore.getState().recordsByWorkspaceId.workspace?.blocked?.waitingPermissionIds).toEqual([]);
});

test("a new handler does not redraw the component but is the one that runs", async () => {
  const calls: string[] = [];
  let renders = 0;
  const Row = memoWithLatestHandlers(function Row(props: { title: string; onOpen: () => void; format: (title: string) => string }) {
    renders += 1;
    return <button type="button" onClick={props.onOpen}>{props.format(props.title)}</button>;
  });
  const plain = (title: string) => title;
  await act(async () => root.render(<Row title="Notes" format={plain} onOpen={() => calls.push("first")} />));
  await act(async () => root.render(<Row title="Notes" format={plain} onOpen={() => calls.push("second")} />));
  expect(renders).toBe(1);
  host.querySelector("button")?.click();
  expect(calls).toEqual(["second"]);
  await act(async () => root.render(<Row title="Plans" format={plain} onOpen={() => calls.push("second")} />));
  expect(host.textContent).toBe("Plans");
  await act(async () => root.render(<Row title="Plans" format={(title) => title.toUpperCase()} onOpen={() => calls.push("second")} />));
  expect(host.textContent).toBe("PLANS");
});

test("expanded script calls are reused until the step changes", () => {
  const part = (status: string): DynamicToolUIPart => ({
    type: "dynamic-tool", toolCallId: "script", toolName: "execute", state: "output-available", input: {}, output: "ok",
    callProviderMetadata: { openwork: { codeMode: { calls: [{ tool: "crm.search", status, input: { q: "a" } }] } } },
  });
  const running = part("running");
  const calls = codeModeToolCalls(running);
  expect(codeModeToolCalls(running)).toBe(calls);
  expect(calls?.[0]?.state).toBe("input-streaming");
  running.callProviderMetadata = part("completed").callProviderMetadata;
  expect(codeModeToolCalls(running)?.[0]?.state).toBe("output-available");
});

test("highlighted replies are ready on return unless they name another chat", async () => {
  const reply = "Run this:\n\n```js\nconst a = 1;\n```";
  expect(readHighlightedMarkdownHtml(reply)).toBeUndefined();
  const html = await renderHighlightedMarkdownHtml(reply);
  expect(readHighlightedMarkdownHtml(reply)).toBe(html);
  const linked = `${reply}\n\nSee ses_abc123.`;
  await renderHighlightedMarkdownHtml(linked);
  expect(readHighlightedMarkdownHtml(linked)).toBeUndefined();
});

test("preloads the newest top-level chats across projects", () => {
  const runtime = { opencodeBaseUrl: "http://localhost/opencode2", runtimeWorkspaceId: "one", token: "token" };
  const recent = recentConversations([
    { ...runtime, sessions: [
      { id: "old", time: { updated: 1 } }, { id: "child", parentID: "old", time: { updated: 9 } },
      { id: "archived", time: { updated: 8, archived: 8 } }, { id: "new", time: { updated: 7 } },
    ] },
    { ...runtime, runtimeWorkspaceId: "two", sessions: [{ id: "other", time: { updated: 5 } }] },
  ]);
  expect(recent.map(({ sessionId, runtimeWorkspaceId }) => [sessionId, runtimeWorkspaceId])).toEqual([["new", "one"], ["other", "two"], ["old", "one"]]);
  const many = Array.from({ length: 150 }, (_, index) => ({ id: `chat-${index}`, time: { updated: index } }));
  expect(recentConversations([{ ...runtime, sessions: many }])).toHaveLength(100);
});

test("recent chats are read ahead only while preloading is on", async () => {
  const reads: string[] = [];
  const request = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    reads.push(input instanceof Request ? input.url : String(input));
    return Response.json({ data: [] });
  }, { preconnect: () => {} }));
  const runtimes = [{ opencodeBaseUrl: "http://localhost/workspace/one/opencode2", runtimeWorkspaceId: "one", token: "token",
    sessions: [{ id: "ses_recent", time: { updated: 1 } }] }];
  function Preload({ enabled }: { enabled: boolean }) {
    useWarmRecentConversations({ enabled, draftScope: null, runtimes });
    return null;
  }
  const render = async (enabled: boolean) => {
    await act(async () => root.render(<QueryClientProvider client={getReactQueryClient()}><Preload enabled={enabled} /></QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  };
  try {
    await render(false);
    expect(reads).toEqual([]);
    await render(true);
    expect(reads.some((url) => url.includes("/session/ses_recent/message"))).toBe(true);
  } finally {
    await act(async () => root.render(null));
    request.mockRestore();
  }
});

test("a working side chat still marks its parent as working", () => {
  const groups = [{ workspace: { id: "one" }, sessions: [{ id: "main", title: "Main" }, { id: "side", title: "Side" }] }];
  const sideChats = { [JSON.stringify(["one", "main"])]: [{ workspaceId: "one", sessionId: "side" }] };
  const idle = { main: "idle", side: "idle" };
  expect(withSideChatActivity(idle, sideChats, groups)).toBe(idle);
});
