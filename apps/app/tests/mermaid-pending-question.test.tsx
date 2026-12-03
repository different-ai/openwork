/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UIMessage } from "ai";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const previousIntersectionObserver = Reflect.get(globalThis, "IntersectionObserver");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Reflect.set(globalThis, "IntersectionObserver", undefined);

mock.module("dompurify", () => ({
  default: {
    sanitize: (value: string) => value,
  },
}));

const renderCalls: string[] = [];
mock.module("mermaid", () => ({
  default: {
    initialize: () => {},
    render: async (id: string, source: string) => {
      renderCalls.push(source);
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" viewBox="0 0 120 40"><g><text>${source.split("\n")[0] ?? "diagram"}</text></g></svg>`,
      };
    },
  },
}));

const { isClosedFencedCodeToken, createStreamingMarkdownRenderer } = await import("../src/components/markdown/markdown-primitive");
const { MarkdownBlock } = await import("../src/components/markdown/markdown");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { MessageList } = await import("../src/components/chat/message-list");
const { QuestionPanel } = await import("../src/react-app/domains/session/modals/question-modal");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { DenAuthProvider } = await import("../src/react-app/domains/cloud/den-auth-provider");
const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  renderCalls.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  Reflect.set(globalThis, "IntersectionObserver", previousIntersectionObserver);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function flushMermaid() {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

function renderMessageList(options: {
  messages: UIMessage[];
  status: "streaming" | "ready";
  activityStatus: "responding" | "waiting" | "idle";
  trailing?: React.ReactNode;
}) {
  return createElement(QueryClientProvider, {
    client: queryClient,
    children: createElement(DenAuthProvider, {
      children: createElement(PlatformProvider, {
        value: createDefaultPlatform(),
        children: createElement(
          MemoryRouter,
          null,
          createElement(
            DesktopConfigProvider,
            null,
            createElement(MessageListProvider, {
              workspaceId: "workspace_fixture",
              sessionId: "session_fixture",
              showThinking: false,
              developerMode: false,
              displaySuggestions: false,
              providerConnectedCount: 1,
              dispatchAction: () => {},
              setPrompt: () => {},
              onRevertToUserMessage: () => {},
              onForkAtMessage: () => {},
              onEditUserMessage: () => {},
              onRunCommand: () => {},
              onMcpReconnect: async () => {
                throw new Error("Unexpected reconnect");
              },
              onMcpReopenAuthorization: async () => {},
              children: createElement(MessageList, {
                messages: options.messages,
                status: options.status,
                activityStatus: options.activityStatus,
                trailing: options.trailing,
              }),
            }),
          ),
        ),
      }),
    }),
  });
}

describe("isClosedFencedCodeToken", () => {
  test("detects closed fences across backticks, tildes, lengths, indentation, and line endings", () => {
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n```")).toBe(true);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n```\n")).toBe(true);
    expect(isClosedFencedCodeToken("```mermaid\r\nflowchart LR\r\n  A --> B\r\n```  \r\n")).toBe(true);
    expect(isClosedFencedCodeToken("  ```mermaid\nflowchart LR\n  A --> B\n   ```")).toBe(true);
    expect(isClosedFencedCodeToken("~~~mermaid\nflowchart LR\n  A --> B\n~~~")).toBe(true);
    expect(isClosedFencedCodeToken("````mermaid\nflowchart LR\n  A --> B\n````")).toBe(true);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n````")).toBe(true);
    expect(isClosedFencedCodeToken("```mermaid\n```")).toBe(true);
    expect(isClosedFencedCodeToken("    indented code")).toBe(true);
  });

  test("rejects unclosed or invalidly closed fences", () => {
    expect(isClosedFencedCodeToken("```mermaid")).toBe(false);
    expect(isClosedFencedCodeToken("```mermaid\n")).toBe(false);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B")).toBe(false);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n``")).toBe(false);
    expect(isClosedFencedCodeToken("````mermaid\nflowchart LR\n  A --> B\n```")).toBe(false);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n~~~")).toBe(false);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n```extra")).toBe(false);
    expect(isClosedFencedCodeToken("```mermaid\nflowchart LR\n  A --> B\n    ```")).toBe(false);
  });
});

describe("Mermaid streaming guards", () => {
  test("defers an incomplete fence while streaming, renders as soon as the fence closes, and does not re-render on trailing text", async () => {
    const partial = "Here is the architecture:\n\n```mermaid\nflowchart LR\n  A[Client] -->";
    await act(async () => {
      root?.render(
        <PlatformProvider value={createDefaultPlatform()}>
          <MarkdownBlock text={partial} streaming />
        </PlatformProvider>,
      );
    });
    await flushMermaid();

    const incomplete = container?.querySelector<HTMLElement>("[data-openwork-mermaid]");
    expect(incomplete).not.toBeNull();
    expect(incomplete?.dataset.openworkMermaidIncomplete).toBe("true");
    expect(incomplete?.dataset.openworkMermaidState).toBe("source");
    expect(renderCalls).toHaveLength(0);

    const closed = "Here is the architecture:\n\n```mermaid\nflowchart LR\n  A[Client] --> B[API]\n```";
    await act(async () => {
      root?.render(
        <PlatformProvider value={createDefaultPlatform()}>
          <MarkdownBlock text={closed} streaming />
        </PlatformProvider>,
      );
    });
    await flushMermaid();

    const completed = container?.querySelector<HTMLElement>("[data-openwork-mermaid]");
    expect(completed?.dataset.openworkMermaidIncomplete).toBeUndefined();
    expect(completed?.dataset.openworkMermaidState).toBe("rendered");
    expect(completed?.querySelector("svg")).not.toBeNull();
    expect(renderCalls).toHaveLength(1);

    const withTrailing = `${closed}\n\nShould we add caching?`;
    await act(async () => {
      root?.render(
        <PlatformProvider value={createDefaultPlatform()}>
          <MarkdownBlock text={withTrailing} streaming />
        </PlatformProvider>,
      );
    });
    await flushMermaid();

    const afterTrailing = container?.querySelector<HTMLElement>("[data-openwork-mermaid]");
    expect(afterTrailing).toBe(completed);
    expect(afterTrailing?.dataset.openworkMermaidState).toBe("rendered");
    expect(renderCalls).toHaveLength(1);
  });

  test("renders a completed fence while keeping a second mid-stream incomplete fence in source view", async () => {
    const text = [
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
      "",
      "```mermaid",
      "flowchart TD",
      "  C -->",
    ].join("\n");

    await act(async () => {
      root?.render(
        <PlatformProvider value={createDefaultPlatform()}>
          <MarkdownBlock text={text} streaming />
        </PlatformProvider>,
      );
    });
    await flushMermaid();

    const diagrams = Array.from(container?.querySelectorAll<HTMLElement>("[data-openwork-mermaid]") ?? []);
    expect(diagrams).toHaveLength(2);
    expect(diagrams[0]?.dataset.openworkMermaidState).toBe("rendered");
    expect(diagrams[1]?.dataset.openworkMermaidState).toBe("source");
    expect(diagrams[1]?.dataset.openworkMermaidIncomplete).toBe("true");
    expect(renderCalls).toEqual(["flowchart LR\n  A --> B"]);
  });

  test("renders an unclosed Mermaid fence once streaming finishes", async () => {
    const unclosed = "```mermaid\nflowchart LR\n  A --> B";
    await act(async () => {
      root?.render(
        <PlatformProvider value={createDefaultPlatform()}>
          <MarkdownBlock text={unclosed} streaming />
        </PlatformProvider>,
      );
    });
    await flushMermaid();
    expect(renderCalls).toHaveLength(0);
    expect(container?.querySelector<HTMLElement>("[data-openwork-mermaid]")?.dataset.openworkMermaidState).toBe("source");

    await act(async () => {
      root?.render(
        <PlatformProvider value={createDefaultPlatform()}>
          <MarkdownBlock text={unclosed} streaming={false} />
        </PlatformProvider>,
      );
    });
    await flushMermaid();
    expect(renderCalls).toHaveLength(1);
    expect(container?.querySelector<HTMLElement>("[data-openwork-mermaid]")?.dataset.openworkMermaidState).toBe("rendered");
  });

  test("reuses stable Mermaid block objects when streaming appends trailing paragraphs", () => {
    const renderer = createStreamingMarkdownRenderer("chat");
    const base = "Intro\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nFirst line";
    const first = renderer.render(base);
    const second = renderer.render(`${base} more words`);
    expect(second[1]).toBe(first[1]);
  });
});

describe("Mermaid diagrams with a pending question tool", () => {
  test("renders the Mermaid diagram in the transcript while a question card is actively pending", async () => {
    const messages: UIMessage[] = [
      {
        id: "msg_user",
        role: "user",
        parts: [{ type: "text", text: "Show me the deployment flow and ask how to proceed." }],
        metadata: { opencode: { created: 1 } },
      },
      {
        id: "msg_asst",
        role: "assistant",
        parts: [
          {
            type: "text",
            text: [
              "Here is the proposed flow:",
              "",
              "```mermaid",
              "flowchart LR",
              "  Build[Build] --> Staging[Staging] --> Prod[Production]",
              "```",
              "",
              "```bash",
              "pnpm deploy",
              "```",
            ].join("\n"),
            state: "done",
          },
          {
            type: "dynamic-tool",
            toolName: "question",
            toolCallId: "call_question_1",
            state: "input-available",
            input: {
              questions: [
                {
                  header: "Deploy target",
                  question: "Which environment should we deploy to first?",
                  options: [
                    { label: "Staging", description: "Deploy to staging first" },
                    { label: "Production", description: "Deploy straight to production" },
                  ],
                },
              ],
            },
          },
        ],
        metadata: { opencode: { created: 2 } },
      },
    ];

    const questionCard = createElement(QuestionPanel, {
      variant: "thread",
      busy: false,
      requestId: "req_1",
      questions: [
        {
          header: "Deploy target",
          question: "Which environment should we deploy to first?",
          options: [
            { label: "Staging", description: "Deploy to staging first" },
            { label: "Production", description: "Deploy straight to production" },
          ],
        },
      ],
      onReply: () => {},
    });

    await act(async () => {
      root?.render(
        renderMessageList({
          messages,
          status: "streaming",
          activityStatus: "waiting",
          trailing: questionCard,
        }),
      );
    });
    await flushMermaid();

    const diagram = container?.querySelector<HTMLElement>("[data-openwork-mermaid]");
    expect(diagram).not.toBeNull();
    expect(diagram?.dataset.openworkMermaidState).toBe("rendered");
    expect(diagram?.querySelector("svg")).not.toBeNull();
    expect(container?.textContent).toContain("Which environment should we deploy to first?");
    // Active turn should still suppress shell Run buttons until the turn finishes.
    expect(container?.querySelector("[data-openwork-code-run-button]")).toBeNull();
  });

  test("renders a closed Mermaid diagram even when the text part is the last part while waiting on a question", async () => {
    const messages: UIMessage[] = [
      {
        id: "msg_user",
        role: "user",
        parts: [{ type: "text", text: "Diagram please" }],
        metadata: { opencode: { created: 1 } },
      },
      {
        id: "msg_asst",
        role: "assistant",
        parts: [
          {
            type: "text",
            text: "```mermaid\nflowchart TD\n  Start --> Choice\n```",
            state: "done",
          },
        ],
        metadata: { opencode: { created: 2 } },
      },
    ];

    await act(async () => {
      root?.render(
        renderMessageList({
          messages,
          status: "streaming",
          activityStatus: "waiting",
        }),
      );
    });
    await flushMermaid();

    const diagram = container?.querySelector<HTMLElement>("[data-openwork-mermaid]");
    expect(diagram?.dataset.openworkMermaidState).toBe("rendered");
    expect(diagram?.querySelector("svg")).not.toBeNull();
  });

  test("keeps a mid-stream unclosed Mermaid fence in source view while assistant is responding", async () => {
    const messages: UIMessage[] = [
      {
        id: "msg_user",
        role: "user",
        parts: [{ type: "text", text: "Draw a diagram" }],
        metadata: { opencode: { created: 1 } },
      },
      {
        id: "msg_asst",
        role: "assistant",
        parts: [
          {
            type: "text",
            text: "```mermaid\nflowchart TD\n  Start -->",
            state: "streaming",
          },
        ],
        metadata: { opencode: { created: 2 } },
      },
    ];

    await act(async () => {
      root?.render(
        renderMessageList({
          messages,
          status: "streaming",
          activityStatus: "responding",
        }),
      );
    });
    await flushMermaid();

    const diagram = container?.querySelector<HTMLElement>("[data-openwork-mermaid]");
    expect(diagram?.dataset.openworkMermaidState).toBe("source");
    expect(diagram?.dataset.openworkMermaidIncomplete).toBe("true");
    expect(renderCalls).toHaveLength(0);
  });
});
