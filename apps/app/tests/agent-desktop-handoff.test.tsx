import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { PersonalAgentChatTurn } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

import type * as Artifacts from "../src/react-app/domains/agents/agent-artifacts";
import type * as ChatStore from "../src/react-app/domains/agents/agent-chat-store";
import type * as SidePane from "../src/react-app/domains/agents/agent-side-pane";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

let surface: typeof Artifacts;
let store: typeof ChatStore;
let sidePane: typeof SidePane;

const SESSION = "ses_sales";

const VIEWER_URL = `https://computer.example.test/vnc/${"a".repeat(43)}`;
const PAGE = {
  type: "page",
  id: "tab-1",
  url: "https://example.com/pricing",
  title: "Pricing",
  back: true,
  forward: false,
  tabs: [
    { id: "tab-1", url: "https://example.com/pricing", title: "Pricing" },
    { id: "tab-2", url: "https://example.org/", title: "Example Org" },
  ],
};

class FakeSocket {
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readonly sent: string[] = [];
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  readyState = 0;
  binaryType = "blob";

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
    setTimeout(() => {
      if (this.readyState === 3) return;
      this.readyState = 1;
      this.emit("message", { data: JSON.stringify(PAGE) });
      this.emit("message", { data: new Blob(["frame"]) });
    }, 0);
  }

  addEventListener(type: string, listener: (event: { data?: unknown }) => void) {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
  }

  emit(type: string, event: { data?: unknown } = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close");
  }
}

let ownsDom = false;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
const restore: Array<() => void> = [];

beforeAll(async () => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const socket = Reflect.get(globalThis, "WebSocket");
  const bitmap = Reflect.get(globalThis, "createImageBitmap");
  const context = HTMLCanvasElement.prototype.getContext;
  Reflect.set(globalThis, "WebSocket", FakeSocket);
  Reflect.set(globalThis, "createImageBitmap", async () => ({ width: 1280, height: 800, close() {} }));
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage() {},
    getImageData: () => ({ data: [0, 0, 0, 255] }),
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  restore.push(() => {
    Reflect.set(globalThis, "WebSocket", socket);
    Reflect.set(globalThis, "createImageBitmap", bitmap);
    HTMLCanvasElement.prototype.getContext = context;
  });
  surface = await import("../src/react-app/domains/agents/agent-artifacts");
  store = await import("../src/react-app/domains/agents/agent-chat-store");
  sidePane = await import("../src/react-app/domains/agents/agent-side-pane");
});

afterAll(async () => {
  for (const undo of restore) undo();
  if (ownsDom) await GlobalRegistrator.unregister();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  FakeSocket.instances = [];
  store.useAgentChatStore.setState({ sides: {} });
});

function makeRuntime(viewerCalls: Array<{ view: string; control: boolean; takeover?: boolean }>): AgentsRuntime {
  const client = {
    openPersonalAgentThreadDesktopViewer: async (_orgId: string, _agentId: string, input: { view: string; control: boolean; takeover?: boolean }) => {
      viewerCalls.push({ view: input.view, control: input.control, ...(input.takeover ? { takeover: true } : {}) });
      return { ok: true, data: { state: "connected", url: VIEWER_URL, expiresAt: Date.now() + 60_000, paused: input.control } };
    },
    runPersonalAgentThreadDesktopAction: async () => ({ ok: true }),
    stopPersonalAgentThread: async () => {},
  } as unknown as AgentsRuntime["client"];
  return { denBaseUrl: "https://den.example.test", organizationId: "org_1", principal: "member_1", client };
}

const turns: PersonalAgentChatTurn[] = [];

async function settle(ms = 40) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function WindowRightPane() {
  const sides = store.useAgentChatStore((state) => state.sides);
  const open = Object.values(sides).some((side) => side.opened);
  const close = () => {
    for (const key of Object.keys(sides)) store.useAgentChatStore.getState().setSide(key, { opened: null });
  };
  return open ? <sidePane.AgentSidePane sessionId={SESSION} titlebar onClose={close} /> : null;
}

async function renderSurface(runtime: AgentsRuntime) {
  const { AgentArtifactSurface, AgentDesktopBar } = surface;
  const { createRoot } = await import("react-dom/client");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container ??= document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={queryClient}>
        <AgentArtifactSurface runtime={runtime} agentId="pga_sales" sessionId={SESSION} agentName="Sales Coach" turns={turns} enabled desktopEnabled>
          <AgentDesktopBar agentName="Sales Coach" />
        </AgentArtifactSurface>
        <WindowRightPane />
      </QueryClientProvider>,
    );
  });
}

async function openBrowser() {
  const open = container?.querySelector<HTMLButtonElement>("[data-agent-open-browser]");
  await act(async () => {
    open?.click();
  });
  await settle();
}

describe("personal agent browser panel hand-off", () => {
  test("opens in the window's right pane like the built-in browser: tabs in the title bar, toolbar and page in the joined card, no take-control buttons", async () => {
    const viewerCalls: Array<{ view: string; control: boolean; takeover?: boolean }> = [];
    await renderSurface(makeRuntime(viewerCalls));
    await openBrowser();

    const panel = container?.querySelector('[data-agent-desktop-panel="browser"]');
    expect(panel).not.toBeNull();
    expect(viewerCalls).toEqual([{ view: "browser", control: false }]);
    const pane = container?.querySelector(`[data-agent-side-pane="${SESSION}"]`);
    const titlebar = pane?.querySelector("[data-panel-titlebar]");
    const card = pane?.querySelector("[data-panel-card]");
    expect(card?.contains(panel ?? null)).toBe(true);
    expect(container?.querySelector("[data-agent-artifact-layout]")?.contains(panel ?? null)).toBe(false);
    expect([...titlebar?.querySelectorAll("[data-agent-desktop-tab]") ?? []].map((tab) => tab.textContent)).toEqual(["Pricing", "Example Org"]);
    expect(titlebar?.querySelector('[data-agent-desktop-view="computer"]')?.textContent).toBe("Computer");
    expect(titlebar?.querySelector('button[aria-label="New tab"]')).not.toBeNull();
    expect(titlebar?.querySelector('button[aria-label="Close side panel"]')).not.toBeNull();
    const toolbar = panel?.querySelector("[data-browser-toolbar]");
    expect(toolbar?.querySelector<HTMLInputElement>('input[aria-label="Address"]')?.value).toBe("example.com/pricing");
    expect(toolbar?.querySelector('button[aria-label="Back"]')).not.toBeNull();
    expect(panel?.querySelector('[data-browser-page] [aria-label="Browser live view"]')).not.toBeNull();
    const labels = [...pane?.querySelectorAll("button") ?? []].map((button) => button.textContent?.trim());
    expect(labels).not.toContain("Take control");
    expect(labels).not.toContain("Hand back");
    expect(panel?.querySelector("footer")).toBeNull();
  });

  test("reopens the same side view after the chat is left and opened again, and closes from the pane", async () => {
    const viewerCalls: Array<{ view: string; control: boolean; takeover?: boolean }> = [];
    const runtime = makeRuntime(viewerCalls);
    await renderSurface(runtime);
    await openBrowser();
    await act(async () => {
      container?.querySelector<HTMLButtonElement>('[data-agent-desktop-view="computer"]')?.click();
    });
    await settle();

    await act(async () => root?.unmount());
    root = null;
    expect(container?.querySelector("[data-agent-desktop-panel]")).toBeNull();

    await renderSurface(runtime);
    await settle();
    expect(container?.querySelector('[data-agent-desktop-panel="computer"]')).not.toBeNull();
    expect(container?.querySelector('[data-panel-titlebar] [data-agent-desktop-view="computer"]')?.getAttribute("aria-current")).toBe("page");

    await act(async () => {
      container?.querySelector<HTMLButtonElement>('button[aria-label="Close side panel"]')?.click();
    });
    await settle();
    expect(container?.querySelector("[data-agent-side-pane]")).toBeNull();
    expect(container?.querySelector("[data-agent-desktop-panel]")).toBeNull();
  });

  test("typing an address takes control once, stopping the agent, and the next message hands it back", async () => {
    const viewerCalls: Array<{ view: string; control: boolean; takeover?: boolean }> = [];
    const runtime = makeRuntime(viewerCalls);
    await renderSurface(runtime);
    await openBrowser();

    const address = container?.querySelector<HTMLInputElement>('input[aria-label="Address"]');
    expect(address).not.toBeNull();
    await act(async () => {
      address?.focus();
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setValue?.call(address, "example.org/docs");
      address?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      address?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await settle();

    expect(viewerCalls).toEqual([{ view: "browser", control: false }, { view: "browser", control: true, takeover: true }]);
    const controlSocket = FakeSocket.instances.at(-1);
    expect(controlSocket?.sent.map((message) => (message === "ack" ? message : JSON.parse(message)))).toContainEqual({ type: "navigate", url: "https://example.org/docs" });
    const chatKey = store.agentChatKey(makeRuntime([]), "pga_sales");
    expect(store.useAgentChatStore.getState().sides[chatKey]?.control).toBe(true);
    expect(container?.querySelector("[data-agent-desktop-status]")?.textContent).toBe("You have control. Sales Coach stopped. Send a message to hand it back.");

    await act(async () => root?.unmount());
    root = null;
    await renderSurface(runtime);
    await settle();
    expect(viewerCalls.at(-1)).toEqual({ view: "browser", control: true });
    expect(viewerCalls.filter((call) => call.takeover)).toHaveLength(1);

    let handBack = false;
    await act(async () => {
      handBack = store.takeBackDesktop(chatKey);
    });
    await settle();
    expect(handBack).toBe(true);
    expect(viewerCalls.at(-1)).toEqual({ view: "browser", control: false });
    expect(store.useAgentChatStore.getState().sides[chatKey]?.control).toBe(false);
    expect(container?.querySelector('[data-agent-desktop-status="control"]')).toBeNull();
  });

  test("pressing on the live page takes control without a button", async () => {
    const viewerCalls: Array<{ view: string; control: boolean; takeover?: boolean }> = [];
    await renderSurface(makeRuntime(viewerCalls));
    await openBrowser();

    const live = container?.querySelector<HTMLElement>('[aria-label="Browser live view"]');
    expect(live?.getAttribute("data-remote-desktop-control")).toBe("agent");
    await act(async () => {
      live?.querySelector("canvas")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    });
    await settle();

    expect(viewerCalls.at(-1)).toEqual({ view: "browser", control: true, takeover: true });
    expect(container?.querySelector('[aria-label="Browser live view"]')?.getAttribute("data-remote-desktop-control")).toBe("person");
  });
});
