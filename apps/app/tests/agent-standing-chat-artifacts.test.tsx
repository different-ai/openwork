import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as den from "../src/app/lib/den";
import { OfficeVisualReviewEnabled } from "../src/lib/target-provider";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ArtifactCards, OPENWORK_APP_MEDIA_TYPE, useArtifactHost } from "@openwork/artifacts";
import type { PersonalAgentChatTurn } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

import { AgentArtifactSurface, AgentDesktopBar, AgentDesktopCards } from "../src/react-app/domains/agents/agent-artifacts";
import { AgentSidePane } from "../src/react-app/domains/agents/agent-side-pane";
import { useAgentChatStore } from "../src/react-app/domains/agents/agent-chat-store";
import { agentThreadTimeline } from "../src/react-app/domains/agents/agent-thread-messages";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { standingThreadKey } from "../src/react-app/domains/agents/use-agents";

let ownsDom = false;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  useAgentChatStore.setState({ sides: {} });
});

function WindowRightPane() {
  const sides = useAgentChatStore((state) => state.sides);
  const open = Object.values(sides).some((side) => side.opened);
  const close = () => {
    for (const key of Object.keys(sides)) useAgentChatStore.getState().setSide(key, { opened: null });
  };
  return open ? <AgentSidePane sessionId="ses_sales" titlebar onClose={close} /> : null;
}

function makeTurn(overrides: Partial<PersonalAgentChatTurn> = {}): PersonalAgentChatTurn {
  return {
    id: "turn-1",
    clientMessageId: "client-1",
    message: "Prepare a weekly sales recap",
    reply: "Here is your recap and interactive dashboard.",
    error: null,
    status: "succeeded",
    createdAt: "2026-12-01T18:00:00.000Z",
    finishedAt: "2026-12-01T18:00:05.000Z",
    ...overrides,
  };
}

function makeRuntime(overrides: Partial<AgentsRuntime["client"]> = {}): AgentsRuntime {
  const client = {
    getPersonalAgentThreadFile: async () => new Response("# Weekly Recap\n\nPipeline grew 20%.", {
      status: 200,
      headers: { "content-type": "text/markdown" },
    }),
    getPersonalAgentThreadFilePreview: async () => null,
    getPersonalAgentThreadFilePreviewPage: async () => new Response(new Uint8Array(), { status: 404 }),
    openPersonalAgentThreadApp: async () => ({
      html: "<!doctype html><html><body><h1>Sales Pipeline App</h1></body></html>",
      result: { content: [{ type: "text", text: "Ready" }] },
    }),
    callPersonalAgentThreadApp: async () => ({ result: { content: [{ type: "text", text: "ok" }] } }),
    openPersonalAgentThreadDesktopViewer: async () => ({ ok: true, data: { state: "paused" } }),
    runPersonalAgentThreadDesktopAction: async () => ({ ok: true }),
    stopPersonalAgentThread: async () => {},
    ...overrides,
  } as unknown as AgentsRuntime["client"];
  return {
    denBaseUrl: "https://den.example.test",
    organizationId: "org_1",
    principal: "member_1",
    client,
  };
}

describe("personal agent standing-chat artifacts", () => {
  test("the agent artifact host follows Office review and reports usage only on preview", async () => {
    const { createRoot } = await import("react-dom/client");
    const queryClient = new QueryClient();
    const runtime = makeRuntime();
    container = document.createElement("div");
    root = createRoot(container);
    function HostProbe() {
      const host = useArtifactHost();
      return host.officeVisualReview ? <button onClick={host.onOfficeVisualReview}>Preview</button> : null;
    }
    const used = spyOn(den, "markFeatureUsed").mockImplementation(() => {});
    try {
      for (const enabled of [false, true]) {
        await act(async () => root?.render(
          <QueryClientProvider client={queryClient}>
            <OfficeVisualReviewEnabled.Provider value={enabled}>
              <AgentArtifactSurface runtime={runtime} agentId="agent" sessionId="session" turns={[]} enabled>
                <HostProbe />
              </AgentArtifactSurface>
            </OfficeVisualReviewEnabled.Provider>
          </QueryClientProvider>,
        ));
        expect(Boolean(container.querySelector("button"))).toBe(enabled);
        expect(used).not.toHaveBeenCalled();
      }
      container.querySelector("button")?.click();
      expect(used).toHaveBeenCalledWith("officeVisualReview");
    } finally {
      used.mockRestore();
      queryClient.clear();
    }
  });

  test("agentThreadTimeline splits chat groups at turns with outputs so cards sit under the reply that made them", () => {
    const first = makeTurn({
      id: "turn-1",
      clientMessageId: "c1",
      createdAt: "2026-12-01T18:00:00.000Z",
      outputs: [{ id: "fl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Weekly Recap.md", mediaType: "text/markdown", size: 42 }],
    });
    const second = makeTurn({
      id: "turn-2",
      clientMessageId: "c2",
      createdAt: "2026-12-01T18:05:00.000Z",
      message: "Thanks!",
      reply: "You're welcome.",
    });
    const items = agentThreadTimeline([first, second], [], null);
    expect(items).toHaveLength(2);
    expect(items[0]?.kind).toBe("chat");
    expect(items[1]?.kind).toBe("chat");
    if (items[0]?.kind === "chat" && items[1]?.kind === "chat") {
      expect(items[0].outputs?.map((file) => file.name)).toEqual(["Weekly Recap.md"]);
      expect(items[1].outputs).toBeUndefined();
    }
  });

  test("renders Workbot-parity ArtifactCards, opens ArtifactView beside the chat, and supports both files and OpenWork Apps", async () => {
    const { createRoot } = await import("react-dom/client");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let openedAppId: string | null = null;
    const runtime = makeRuntime({
      openPersonalAgentThreadApp: async (_orgId, _agentId, appId) => {
        openedAppId = appId;
        return {
          html: "<!doctype html><html><body><h1>Sales Pipeline App</h1></body></html>",
          result: { content: [{ type: "text", text: "Ready" }] },
        };
      },
    });
    const outputs = [
      { id: "fl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Weekly Recap.md", mediaType: "text/markdown", size: 42, updatedAt: 1000 },
      { id: "app:cob_01m8fqg1weebrbv3qjxzrhvc0e", name: "Sales Pipeline", mediaType: OPENWORK_APP_MEDIA_TYPE, size: 0, updatedAt: 1001 },
    ];
    const turns = [makeTurn({ outputs })];

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <AgentArtifactSurface runtime={runtime} agentId="pga_sales" sessionId="ses_sales" turns={turns} enabled>
            <ArtifactCards files={outputs} />
          </AgentArtifactSurface>
          <WindowRightPane />
        </QueryClientProvider>,
      );
    });

    const cards = container.querySelectorAll("[data-artifact-card]");
    expect(cards.length).toBe(2);
    expect(container.textContent).toContain("Weekly Recap");
    expect(container.textContent).toContain("Note");
    expect(container.textContent).toContain("Sales Pipeline");
    expect(container.textContent).toContain("Artifact");
    expect(container.querySelector("[data-agent-artifact-panel]")).toBeNull();

    const recapButton = container.querySelector<HTMLButtonElement>('button[aria-label="Weekly Recap, Note"]');
    expect(recapButton).not.toBeNull();
    await act(async () => {
      recapButton?.click();
    });

    const panel = container.querySelector("[data-agent-artifact-panel]");
    expect(panel).not.toBeNull();
    expect(panel?.querySelector("[data-artifact-header]")).toBeNull();
    const toolbar = panel?.querySelector("[data-agent-artifact-toolbar]");
    expect(toolbar?.matches("[data-browser-toolbar]")).toBe(true);
    expect(toolbar?.textContent).toContain("Weekly Recap");
    expect(toolbar?.querySelector('button[aria-label="File actions"]')).not.toBeNull();
    expect(container.querySelector("[data-panel-titlebar]")?.textContent).toContain("Weekly Recap");
    expect(container.querySelector("[data-panel-card]")?.contains(panel)).toBe(true);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(panel?.textContent).toContain("Pipeline grew 20%.");

    const appButton = container.querySelector<HTMLButtonElement>('button[aria-label="Sales Pipeline, Artifact"]');
    expect(appButton).not.toBeNull();
    await act(async () => {
      appButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(openedAppId).toBe("cob_01m8fqg1weebrbv3qjxzrhvc0e");
    const appFrame = container.querySelector<HTMLIFrameElement>("[data-artifact-app-frame]");
    expect(appFrame).not.toBeNull();
    expect(appFrame?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");

    const closeButton = container.querySelector<HTMLButtonElement>('button[aria-label="Close file"]');
    expect(closeButton).not.toBeNull();
    await act(async () => {
      closeButton?.click();
    });
    expect(container.querySelector("[data-agent-artifact-panel]")).toBeNull();
  });

  test("coming back to a chat whose browser task failed reopens the live browser, not the old failure", async () => {
    const { createRoot } = await import("react-dom/client");
    const viewerCalls: string[] = [];
    const runtime = makeRuntime({
      openPersonalAgentThreadDesktopViewer: async (_orgId, _agentId, input) => {
        viewerCalls.push(input.view);
        return { ok: true, data: { state: "paused" } };
      },
    });
    const desktopActivity = {
      views: ["browser" as const],
      status: "failed" as const,
      summary: "Opened linkedin.com/login",
      reason: "The browser task couldn't finish.",
      pages: [{ id: "p1", url: "https://www.linkedin.com/login", title: "linkedin.com/login" }],
    };
    const turns = [makeTurn({ desktop: desktopActivity })];
    const render = async () => {
      container ??= document.body.appendChild(document.createElement("div"));
      root = createRoot(container);
      await act(async () => {
        root?.render(
          <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <AgentArtifactSurface runtime={runtime} agentId="pga_sales" sessionId="ses_sales" agentName="Sales Coach" turns={turns} enabled desktopEnabled>
              <AgentDesktopCards turnId="turn-1" title="Open LinkedIn" activity={desktopActivity} watchable />
            </AgentArtifactSurface>
            <WindowRightPane />
          </QueryClientProvider>,
        );
      });
    };

    await render();
    await act(async () => {
      container?.querySelector<HTMLButtonElement>('[data-remote-browser-card="failed"] button')?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const pane = () => container?.querySelector('[data-agent-desktop-panel="browser"]');
    expect(pane()).not.toBeNull();
    expect(pane()?.querySelector("[data-remote-desktop-loading]")).not.toBeNull();
    expect(pane()?.querySelector("[data-remote-desktop-loading-chrome]")).toBeNull();
    expect(pane()?.textContent).not.toContain("couldn't finish");

    await act(async () => root?.unmount());
    root = null;
    await render();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(pane()).not.toBeNull();
    expect(pane()?.textContent).not.toContain("couldn't finish");
    expect(viewerCalls.length).toBeGreaterThanOrEqual(2);
  });

  test("renders Workbot-style browser cards and opens the live Browser/Computer viewer beside the chat", async () => {
    const { createRoot } = await import("react-dom/client");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewerCalls: Array<{ view: string; control: boolean; wake: boolean; origin?: string }> = [];
    const actionCalls: string[] = [];
    const runtime = makeRuntime({
      openPersonalAgentThreadDesktopViewer: async (_orgId, _agentId, input) => {
        viewerCalls.push({ view: input.view, control: input.control, wake: input.wake, origin: input.origin });
        return { ok: true, data: { state: "paused" } };
      },
      runPersonalAgentThreadDesktopAction: async (_orgId, _agentId, input) => {
        actionCalls.push(input.action);
        return { ok: true };
      },
    });
    const desktopActivity = {
      views: ["browser" as const],
      status: "completed" as const,
      summary: "Opened example.com/pricing",
      pages: [{ id: "p1", url: "https://example.com/pricing", title: "example.com/pricing" }],
    };
    const turns = [makeTurn({ desktop: desktopActivity })];

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <AgentArtifactSurface runtime={runtime} agentId="pga_sales" sessionId="ses_sales" agentName="Sales Coach" turns={turns} enabled desktopEnabled>
            <AgentDesktopBar agentName="Sales Coach" />
            <AgentDesktopCards turnId="turn-1" title="Check competitor pricing" activity={desktopActivity} watchable />
          </AgentArtifactSurface>
          <WindowRightPane />
        </QueryClientProvider>,
      );
    });

    const card = container.querySelector('[data-remote-browser-card="completed"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Opened example.com/pricing");

    const openPreview = card?.querySelector<HTMLButtonElement>("button");
    expect(openPreview?.textContent).toBe("Open preview");
    await act(async () => {
      openPreview?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const panel = container.querySelector('[data-agent-desktop-panel="browser"]');
    expect(panel).not.toBeNull();
    expect(viewerCalls.length).toBeGreaterThanOrEqual(1);
    expect(viewerCalls[0]).toEqual({ view: "browser", control: false, wake: true, origin: self.origin });
    expect(panel?.textContent).toContain("The browser is paused. Resume to keep browsing.");

    const computerSwitch = container.querySelector<HTMLButtonElement>('[data-panel-titlebar] [data-agent-desktop-view="computer"]');
    expect(computerSwitch).not.toBeNull();
    await act(async () => {
      computerSwitch?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const resumeButton = [...panel!.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.includes("Resume"));
    expect(resumeButton).not.toBeNull();
    await act(async () => {
      resumeButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(actionCalls).toEqual(["resume"]);
    expect(viewerCalls.some((call) => call.view === "computer")).toBe(true);

    expect(container.querySelector('[data-agent-desktop-panel="computer"] [data-browser-toolbar]')).toBeNull();
    const closeButton = container.querySelector<HTMLButtonElement>('button[aria-label="Close side panel"]');
    expect(closeButton).not.toBeNull();
    await act(async () => {
      closeButton?.click();
    });
    expect(container.querySelector("[data-agent-desktop-panel]")).toBeNull();
  });

  test("keeps one live browser request while the chat re-renders with polled turns", async () => {
    const { createRoot } = await import("react-dom/client");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewerCalls: string[] = [];
    const cancelled: string[] = [];
    const runtime = makeRuntime({
      openPersonalAgentThreadDesktopViewer: (_orgId, _agentId, input, signal) => {
        viewerCalls.push(input.view);
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            cancelled.push(input.view);
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      },
    });
    const desktopActivity = {
      views: ["browser" as const],
      status: "completed" as const,
      summary: "Opened example.com",
      pages: [{ id: "p1", url: "https://example.com/", title: "example.com" }],
    };
    const renderChat = (poll: number) => (
      <QueryClientProvider client={queryClient}>
        <AgentArtifactSurface
          runtime={runtime}
          agentId="pga_sales" sessionId="ses_sales"
          agentName="Sales Coach"
          turns={[makeTurn({ desktop: { ...desktopActivity }, reply: `Still on example.com (${poll})` })]}
          enabled
          desktopEnabled
        >
          <AgentDesktopCards turnId="turn-1" title="Open example.com" activity={desktopActivity} watchable />
        </AgentArtifactSurface>
        <WindowRightPane />
      </QueryClientProvider>
    );

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(renderChat(0));
    });
    const openPreview = container.querySelector<HTMLButtonElement>('[data-remote-browser-card="completed"] button');
    await act(async () => {
      openPreview?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(viewerCalls).toEqual(["browser"]);

    for (const poll of [1, 2, 3]) {
      await act(async () => {
        root?.render(renderChat(poll));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }

    expect(viewerCalls).toEqual(["browser"]);
    expect(cancelled).toEqual([]);
    expect(container.querySelector('[data-agent-desktop-panel="browser"]')).not.toBeNull();
  });

  test("Stop task stops the agent and refreshes its chat", async () => {
    const { createRoot } = await import("react-dom/client");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let stops = 0;
    const runtime = makeRuntime({
      stopPersonalAgentThread: async () => { stops += 1; },
    });
    const threadKey = standingThreadKey(runtime, "pga_sales");
    queryClient.setQueryData(threadKey, { turns: [] });
    const desktopActivity = {
      views: ["browser" as const],
      status: "working" as const,
      summary: "Opening example.com",
      pages: [{ id: "p1", url: "https://example.com/", title: "example.com" }],
    };
    const turns = [makeTurn({ status: "running", desktop: desktopActivity })];

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <AgentArtifactSurface runtime={runtime} agentId="pga_sales" sessionId="ses_sales" agentName="Sales Coach" turns={turns} enabled desktopEnabled>
            <AgentDesktopCards turnId="turn-1" title="Open example.com" activity={desktopActivity} watchable />
          </AgentArtifactSurface>
          <WindowRightPane />
        </QueryClientProvider>,
      );
    });
    const openPreview = container.querySelector<HTMLButtonElement>('[data-remote-browser-card="working"] button');
    await act(async () => {
      openPreview?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const panel = container.querySelector('[data-agent-desktop-panel="browser"]');
    expect(panel).not.toBeNull();
    const stop = container.querySelector<HTMLButtonElement>("[data-panel-titlebar] [data-agent-desktop-stop]");
    expect(stop?.getAttribute("aria-label")).toBe("Stop task");
    expect(stop?.disabled).toBe(false);
    await act(async () => {
      stop?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(stops).toBe(1);
    expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);
  });
});
