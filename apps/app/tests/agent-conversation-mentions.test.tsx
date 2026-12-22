import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ConversationReference } from "@openwork/types/conversation-references";
import type { MemberSessionListResponse } from "@openwork/types/den/remote-sessions";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });

await import("lexical");
await import("@lexical/react/LexicalComposer.js");
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TextComposer } = await import("../src/react-app/domains/session/surface/composer/text-composer");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const settle = async () => { await act(async () => { await frame(); await frame(); await frame(); }); };

const enabledSessions: MemberSessionListResponse = {
  ceiling: "all",
  optIn: false,
  computers: [
    {
      computerId: "comp_mac",
      label: "Alex's MacBook Pro",
      platform: "darwin",
      online: true,
      lastSeenAt: "2026-11-30T10:00:00.000Z",
      supportsAccess: true,
      access: "all",
      chosen: true,
      effectiveAccess: "all",
      sessionsUpdatedAt: "2026-11-30T10:00:00.000Z",
    },
    {
      computerId: "comp_linux",
      label: "Build Box",
      platform: "linux",
      online: true,
      lastSeenAt: "2026-11-30T09:50:00.000Z",
      supportsAccess: true,
      access: "created",
      chosen: true,
      effectiveAccess: "created",
      sessionsUpdatedAt: null,
    },
  ],
  sessions: [
    {
      key: "session:mac-1",
      computerId: "comp_mac",
      computerLabel: "Alex's MacBook Pro",
      workspaceId: "ws_1",
      workspaceName: "product",
      sessionId: "ses_mac_1",
      title: "Q4 launch plan",
      origin: "local",
      reach: "attachable",
      commandId: null,
      state: "idle",
      waitingFor: null,
      pending: null,
      latestStep: null,
      updatedAt: "2026-11-30T10:00:00.000Z",
    },
    {
      key: "command:cmd_2",
      computerId: "comp_linux",
      computerLabel: "Build Box",
      workspaceId: "ws_2",
      workspaceName: "infra",
      sessionId: "ses_linux_2",
      title: "Deploy pipeline audit",
      origin: "remote",
      reach: "reachable",
      commandId: "cmd_2",
      state: "idle",
      waitingFor: null,
      pending: null,
      latestStep: null,
      updatedAt: "2026-11-30T09:45:00.000Z",
    },
  ],
};

function placeCaretAtEnd(editor: HTMLElement) {
  editor.focus();
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) last = node as Text;
  const range = document.createRange();
  if (last) range.setStart(last, last.textContent?.length ?? 0);
  else range.selectNodeContents(editor);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

test("TextComposer @ mentions list conversations across enabled devices, insert reference chips, and remove chips", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let openedCount = 0;
  let lastDraft = "";
  let selectedRefs: ConversationReference[] = [];

  function Harness() {
    const [draft, setDraft] = useState("Compare @launch");
    const [references, setReferences] = useState<ConversationReference[]>([]);
    lastDraft = draft;
    selectedRefs = references;
    return (
      <TextComposer
        label="Message agent"
        draft={draft}
        onDraftChange={setDraft}
        onSend={() => {}}
        disabled={false}
        sending={false}
        sendLabel="Send message"
        conversationMentions={{
          enabled: true,
          sessions: enabledSessions.sessions,
          data: enabledSessions,
          loading: false,
          error: false,
          onOpenChange: (open) => { if (open) openedCount += 1; },
          onRetry: () => {},
          references,
          onAddReference: (ref) => setReferences((current) => [...current, ref]),
          onRemoveReference: (key) => setReferences((current) => current.filter((item) => item.key !== key)),
        }}
      />
    );
  }

  try {
    await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>); });
    await settle();
    const editor = container.querySelector<HTMLElement>("[contenteditable='true']");
    expect(editor).not.toBeNull();

    await act(async () => { placeCaretAtEnd(editor!); });
    await settle();

    const menu = document.querySelector("[data-agent-conversation-mentions]");
    expect(menu).not.toBeNull();
    expect(openedCount).toBeGreaterThan(0);

    const options = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-agent-conversation-option]"));
    expect(options.length).toBe(1);
    expect(options[0]?.textContent).toContain("Q4 launch plan");
    expect(options[0]?.textContent).toContain("Alex's MacBook Pro");

    await act(async () => { options[0]?.click(); });
    await settle();

    expect(lastDraft).toBe("Compare @Q4 launch plan ");
    expect(selectedRefs).toHaveLength(1);
    expect(selectedRefs[0]?.sessionId).toBe("ses_mac_1");
    expect(selectedRefs[0]?.computerLabel).toBe("Alex's MacBook Pro");

    const chips = container.querySelector("[data-agent-conversation-chips]");
    expect(chips?.textContent).toContain("Q4 launch plan");
    expect(chips?.textContent).toContain("Alex's MacBook Pro");

    const removeButton = chips?.querySelector<HTMLButtonElement>("button");
    await act(async () => { removeButton?.click(); });
    await settle();
    expect(selectedRefs).toHaveLength(0);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test("TextComposer shows neutral locked state when organization ceiling turns off device access", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const offData: MemberSessionListResponse = { ceiling: "off", optIn: false, computers: [], sessions: [] };

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}><TextComposer
          label="Message agent"
          draft="@"
          onDraftChange={() => {}}
          onSend={() => {}}
          disabled={false}
          sending={false}
          sendLabel="Send message"
          conversationMentions={{
            enabled: true,
            sessions: [],
            data: offData,
            loading: false,
            error: false,
            onRetry: () => {},
            references: [],
            onAddReference: () => {},
            onRemoveReference: () => {},
          }}
        /></QueryClientProvider>,
      );
    });
    await settle();
    const editor = container.querySelector<HTMLElement>("[contenteditable='true']");
    await act(async () => { placeCaretAtEnd(editor!); });
    await settle();

    const menu = document.querySelector("[data-agent-conversation-mentions]");
    expect(menu?.textContent).toContain("Your organization turned off access to conversations on other devices.");
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test("TextComposer does not open conversation mentions when feature is off", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}><TextComposer
          label="Message agent"
          draft="@launch"
          onDraftChange={() => {}}
          onSend={() => {}}
          disabled={false}
          sending={false}
          sendLabel="Send message"
        /></QueryClientProvider>,
      );
    });
    await settle();
    const editor = container.querySelector<HTMLElement>("[contenteditable='true']");
    await act(async () => { placeCaretAtEnd(editor!); });
    await settle();

    expect(document.querySelector("[data-agent-conversation-mentions]")).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
