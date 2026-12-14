import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
mock.module("../src/components/model-select", () => ({ ModelSelect: () => null }));
mock.module("../src/react-app/domains/connections/use-org-mcp-connections", () => ({
  useOrgMcpConnections: () => ({ connections: [], loading: false, refresh: () => {} }),
}));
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
