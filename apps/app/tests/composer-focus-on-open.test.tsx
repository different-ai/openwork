import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
mock.module("../src/components/model-select", () => ({ ModelSelect: () => null }));
mock.module("../src/react-app/domains/connections/use-org-mcp-connections", () => ({
  useOrgMcpConnections: () => ({ connections: [], loading: false, refresh: () => {} }),
}));
mock.module("../src/react-app/domains/session/surface/composer/workspace-run-mode-menu", () => ({ WorkspaceRunModeMenu: () => null }));
await import("@lexical/react/LexicalComposer.js");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
const { useComposerStateStore } = await import("../src/react-app/domains/session/surface/composer-state-store");
type ComposerProps = Parameters<typeof ReactSessionComposer>[0];
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const noop = () => {};
const asyncEmpty = async () => [];
function composerProps(sessionId: string): ComposerProps {
  return {
    draft: "", mentions: {}, onDraftChange: noop, onSend: noop, onSteer: noop, onQueue: noop, onStop: noop,
    busy: false, steering: false, queuedCount: 0, disabled: false, statusLabel: "", modelPickerOpen: false,
    selectedModel: { providerID: "openai", modelID: "gpt" }, sessionId,
    onModelPickerOpenChange: noop, onModelChange: noop, attachments: [], onAttachFiles: noop,
    onRemoveAttachment: noop, attachmentsEnabled: true, attachmentsDisabledReason: null,
    modelVariantLabel: "", modelVariant: null, onModelVariantChange: noop, agentLabel: "", selectedAgent: null,
    listAgents: asyncEmpty, onSelectAgent: noop, listCommands: asyncEmpty, recentFiles: [], searchFiles: asyncEmpty,
    onInsertMention: noop, onPasteText: noop, onUnsupportedFileLinks: noop, pastedText: [],
    onExpandPastedText: noop, onRemovePastedText: noop,
  };
}

const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) }); };

async function withComposer(run: (editor: HTMLElement, open: (sessionId: string) => Promise<void>) => Promise<void>) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = async (sessionId: string) => {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><ReactSessionComposer {...composerProps(sessionId)} /></QueryClientProvider>);
    });
    await settle();
  };
  try {
    await render("ses_first");
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Missing editor");
    const button = document.createElement("button"); document.body.append(button); button.focus();
    await run(editor, async (sessionId) => {
      useComposerStateStore.setState({ pendingFocusSessionId: sessionId });
      await render(sessionId);
    });
    button.remove();
  } finally {
    useComposerStateStore.setState({ pendingFocusSessionId: null });
    await act(async () => { root.unmount() }); client.clear(); container.remove();
  }
}

test("opening a chat puts the cursor in the prompt box", async () => {
  await withComposer(async (editor, open) => {
    expect(document.activeElement === editor).toBe(false);
    await open("ses_second");
    expect(document.activeElement === editor).toBe(true);
    expect(useComposerStateStore.getState().pendingFocusSessionId).toBeNull();
  });
});

test("an open dialog keeps focus until it closes", async () => {
  await withComposer(async (editor, open) => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.getClientRects = () => [new DOMRect(0, 0, 100, 100)];
    document.body.append(dialog);
    await open("ses_second");
    expect(document.activeElement === editor).toBe(false);
    await act(async () => { dialog.remove() }); await settle();
    expect(document.activeElement === editor).toBe(true);
  });
});

test("typing in another field is not interrupted", async () => {
  await withComposer(async (editor, open) => {
    const input = document.createElement("input"); document.body.append(input); input.focus();
    await open("ses_second");
    expect(document.activeElement === input).toBe(true);
    expect(document.activeElement === editor).toBe(false);
    input.remove();
  });
});

for (const attribute of ["data-state", "data-closed"]) {
  test(`a dialog that closes through ${attribute} releases the pending focus request`, async () => {
    await withComposer(async (editor, open) => {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.getClientRects = () => [new DOMRect(0, 0, 100, 100)];
      document.body.append(dialog);
      try {
        await open("ses_second");
        expect(document.activeElement === editor).toBe(false);
        dialog.setAttribute(attribute, "closed");
        await settle();
        expect(document.activeElement === editor).toBe(true);
      } finally { dialog.remove(); }
    });
  });
}

test("an empty workspace takes focus on entry, workspace switch and return from another surface", async () => {
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { NewTaskComposer } = await import("../src/react-app/domains/session/chat/new-task-composer");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const button = document.createElement("button");
  document.body.append(button);
  async function show(workspaceId: string | null) {
    const context = { ...composerProps(""), client: null, workspaceId, destination: { workspaceId: workspaceId ?? "" } };
    await act(async () => root.render(<QueryClientProvider client={client}>
      <DenAuthContext.Provider value={{ status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
        {workspaceId && <NewTaskComposer context={context} busy={false} draft="" onDraftChange={noop} onRunTask={noop} />}
      </DenAuthContext.Provider>
    </QueryClientProvider>));
    await settle();
  }
  try {
    for (const workspace of ["first", "second", null, "second"]) {
      button.focus();
      await show(workspace);
      const editor = host.querySelector("[data-composer-editor]");
      if (workspace) {
        expect(editor).not.toBeNull();
        expect(document.activeElement === editor).toBe(true);
      } else expect(document.activeElement === button).toBe(true);
    }
  } finally {
    await act(async () => root.unmount());
    client.clear(); button.remove(); host.remove();
  }
});

test("a focus command goes to the selected pane even when the previous editor is still mounted", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = async (selected: string) => {
    await act(async () => root.render(<QueryClientProvider client={client}>
      {["primary", "secondary"].map(pane => <div key={pane} data-workbench-pane={pane} data-workbench-pane-focused={selected === pane || undefined}>
        <ReactSessionComposer {...composerProps(pane)} />
      </div>)}
    </QueryClientProvider>));
    await settle();
  };
  try {
    await render("primary");
    const [main, side] = host.querySelectorAll<HTMLElement>("[data-composer-editor]");
    main.focus();
    await render("secondary");
    window.dispatchEvent(new Event("openwork:focusPrompt"));
    await settle();
    expect(document.activeElement === side).toBe(true);
    await render("primary");
    window.dispatchEvent(new Event("openwork:focusPrompt"));
    await settle();
    expect(document.activeElement === main).toBe(true);
  } finally {
    await act(async () => root.unmount());
    client.clear(); host.remove();
  }
});

test("a signed-out draft stays editable and sends once a model is available", async () => {
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { NewTaskComposer } = await import("../src/react-app/domains/session/chat/new-task-composer");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const sent: string[] = [];
  const draft = "Please review the latest draft";
  const workspaceId = "personal";
  async function show(modelID: string, modelUnavailable: boolean) {
    const context = { ...composerProps(""), client: null, workspaceId, destination: { workspaceId },
      selectedModel: { providerID: modelID ? "studio" : "", modelID }, modelUnavailable };
    await act(async () => root.render(<QueryClientProvider client={client}>
      <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
        <NewTaskComposer context={context} busy={false} draft={draft} onDraftChange={noop} onRunTask={prompt => { sent.push(prompt); }} />
      </DenAuthContext.Provider>
    </QueryClientProvider>));
    await settle();
    const send = host.querySelector<HTMLButtonElement>('[data-public-ui="composer.button.send"]');
    if (!send) throw new Error("Missing send button");
    return send;
  }
  try {
    for (const unavailable of [false, true]) {
      const button = await show("", unavailable);
      expect(button.disabled).toBe(true);
      const editor = host.querySelector<HTMLElement>("[data-composer-editor]");
      expect(editor?.textContent).toContain(draft);
      expect(editor?.getAttribute("contenteditable")).toBe("true");
      await act(async () => button.click());
      expect(sent).toEqual([]);
    }
    const ready = await show("alpha", false);
    expect(ready.disabled).toBe(false);
    await act(async () => ready.click());
    expect(sent).toEqual([draft]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
