import { afterAll, expect, mock, test } from "bun:test";
import type { SlashCommandOption } from "../src/app/types";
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

const settle = async (ms = 40) => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) }); };
const commands: SlashCommandOption[] = [{ id: "cmd:review", name: "review", source: "command" }];

async function submit(draft: string, listCommands: () => Promise<SlashCommandOption[]>, options: Partial<ComposerProps> = {}) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sent: string[] = [];
  let current = "";
  const render = () => root.render(<QueryClientProvider client={client}><ReactSessionComposer {...composerProps("ses_slash")}
    {...options} inlineSuggestions draft={current} listCommands={listCommands}
    onDraftChange={(next) => { current = next; render(); }}
    onSend={() => { sent.push(`send:${current}`); }} onQueue={() => { sent.push(`queue:${current}`); }} /></QueryClientProvider>);
  await act(async () => { render(); });
  await settle();
  current = draft;
  await act(async () => { render(); });
  await settle();
  const press = async () => {
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Missing editor");
    await act(async () => { editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await settle();
  };
  await press();
  return {
    sent, press,
    draft: () => current,
    notice: () => container.querySelector<HTMLElement>('[data-testid="unknown-slash-command"]'),
    close: async () => { await act(async () => { root.unmount() }); client.clear(); container.remove(); },
  };
}

test("a mistyped command stays in the prompt box with an explanation and a one-click fix", async () => {
  const view = await submit("/revew my change", async () => commands);
  try {
    expect(view.sent).toEqual([]);
    expect(view.draft()).toBe("/revew my change");
    expect(view.notice()?.textContent).toContain("/revew isn’t a command or skill here");
    const fix = view.notice()?.querySelector("button");
    expect(fix?.textContent).toBe("Use /review");
    await act(async () => { fix?.click(); });
    await settle();
    expect(view.draft()).toBe("/review my change");
    expect(view.notice()).toBeNull();
    await view.press();
    expect(view.sent).toEqual(["send:/review my change"]);
  } finally { await view.close(); }
});

test("a mistyped follow-up is not queued while the agent works", async () => {
  const view = await submit("/revew my change", async () => commands, { busy: true });
  try {
    expect(view.sent).toEqual([]);
    expect(view.notice()).not.toBeNull();
  } finally { await view.close(); }
});

test("a known command and an unreadable command list both send", async () => {
  for (const list of [async () => commands, async () => { throw new Error("offline"); }]) {
    const view = await submit("/review my change", list);
    try {
      expect(view.sent).toEqual(["send:/review my change"]);
      expect(view.notice()).toBeNull();
    } finally { await view.close(); }
  }
});
