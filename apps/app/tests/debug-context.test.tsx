/** @jsxImportSource react */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const originalFetch = globalThis.fetch;
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const props = {
  baseUrl: "http://localhost:9/workspace/ws_debug/opencode2", token: "fixture", workspaceRoot: "/test",
  workspaceId: "ws_debug", sessionId: "ses_debug", status: "idle", messageCount: 4,
};

beforeAll(() => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
  globalThis.fetch = originalFetch;
});

test("Context ranks sources, blocks busy and duplicate requests and refreshes only after a native outcome", async () => {
  const { createRoot } = await import("react-dom/client");
  const { getReactQueryClient } = await import("../src/react-app/infra/query-client");
  const { DebugContext } = await import("../src/react-app/domains/session/surface/debug-context");
  const { __createWorkspaceSessionSyncForTest, __applySessionSyncEventForTest } = await import("../src/react-app/domains/session/sync/session-sync");
  const { useSessionActivityStore } = await import("../src/react-app/domains/session/status/session-activity-store");
  const client = getReactQueryClient();
  const sync = { ...props, openworkToken: props.token };
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let posts = 0;
  let count = 0;
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (request: Request) => {
    if (request.method === "POST") {
      posts++;
      return Response.json({ data: { type: "compaction", sessionID: props.sessionId } });
    }
    return Response.json({ data: {
      sessionID: props.sessionId, compactionCount: count, estimatedTotal: 120,
      window: { measured: count ? 0 : 800, limit: 1000, compactionTrigger: 850 },
      buckets: [{ id: "files", tokens: 20 }, { id: "skills", tokens: 100, items: [{ label: "Sample skill", tokens: 95 }] }],
    } });
  } });
  const render = async (status: string) => {
    await act(async () => root.render(<QueryClientProvider client={client}><DebugContext {...props} status={status} /></QueryClientProvider>));
    await settle();
  };
  const settle = () => act(async () => { await Bun.sleep(15); });
  const button = () => Array.from(host.querySelectorAll("button")).find(item => item.textContent?.startsWith("Compact"));
  const event = async (phase: string) => {
    await act(async () => __applySessionSyncEventForTest(sync, {
      type: "session.compaction." + phase, properties: { sessionID: props.sessionId },
    }));
    await settle();
  };
  try {
    await render("busy");
    expect(button()?.disabled).toBe(true);
    await render("idle");
    expect(host.textContent).toContain("80.0%");
    expect(host.textContent.indexOf("Skills")).toBeLessThan(host.textContent.indexOf("Files"));
    expect(button()?.disabled).toBe(false);
    await act(async () => { button()?.click(); });
    await settle();
    expect(posts).toBe(1);
    expect(button()?.disabled).toBe(true);
    expect(host.textContent).not.toContain("Compaction complete");
    await event("started");
    expect(host.textContent).toContain("Summarizing older messages");
    await event("failed");
    expect(host.textContent).toContain("Compaction failed");
    expect(button()?.disabled).toBe(false);
    await act(async () => { button()?.click(); });
    await event("started");
    count++;
    await event("ended");
    expect(posts).toBe(2);
    expect(host.textContent).toContain("12.0%");
    expect(host.textContent).toContain("Estimated input");
    expect(host.textContent).toContain("1 compaction");
    expect(host.textContent).toContain("Compaction complete");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    dispose();
    useSessionActivityStore.getState().removeSession(props.workspaceId, props.sessionId);
  }
});
