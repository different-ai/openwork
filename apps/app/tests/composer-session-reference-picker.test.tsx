import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });

// The composer's import graph reaches Lexical through a cycle; load it first.
const lexical = await import("lexical");
await import("@lexical/react/LexicalComposer.js");
const modelSelect = { ...await import("../src/components/model-select") };
const connections = { ...await import("../src/react-app/domains/connections/use-org-mcp-connections") };
type ModelControls = Parameters<typeof import("../src/components/model-select")["ModelSelect"]>[0];
let capturedModelControls: ModelControls | null = null;
mock.module("../src/components/model-select", () => ({ ...modelSelect, ModelSelect: (props: ModelControls) => {
  capturedModelControls = props;
  return null;
} }));
mock.module("../src/react-app/domains/connections/use-org-mcp-connections", () => ({
  ...connections,
  useOrgMcpConnections: () => ({ connections: [], loading: false, refresh: () => {} }),
}));

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
const { SessionReferenceProvider } = await import("../src/components/chat/session-reference-context");
const { SessionReferenceChip } = await import("../src/components/chat/composer-pill");
const { SessionExtensionsProvider } = await import("../src/react-app/kernel/session-extensions");
const { CloudEngineCatalogContext } = await import("../src/react-app/kernel/cloud-catalog-state");
type EngineCatalog = import("../src/react-app/kernel/cloud-catalog-state").CloudCatalogControls;
type Inventory = import("../src/components/chat/session-reference").SessionReferenceInventory;
type ComposerProps = Parameters<typeof ReactSessionComposer>[0];
type SessionExtensions = Parameters<typeof SessionExtensionsProvider>[0]["value"];
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  mock.module("../src/components/model-select", () => modelSelect);
  mock.module("../src/react-app/domains/connections/use-org-mcp-connections", () => connections);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const settle = async () => { await act(async () => { await frame(); await frame(); await frame(); }); };

const inventories: Inventory[] = [
  {
    workspaceId: "ws_1",
    workspaceTitle: "Website",
    available: true,
    sessions: [
      { id: "ses_current", title: "Current task", time: { created: 500, updated: 500 } },
      { id: "ses_login", title: "Fix login bug", time: { created: 300, updated: 300 } },
      { id: "ses_pricing", title: "Pricing page", time: { created: 200, updated: 200 } },
    ],
  },
  { workspaceId: "ws_private", workspaceTitle: "Private", available: false, sessions: [{ id: "ses_secret", title: "Login secrets" }] },
];

const noop = () => {};
const asyncEmpty = async () => [];

function composerProps(draft: string, onDraftChange: (value: string) => void, onSend: () => void): ComposerProps {
  return {
    draft,
    mentions: {},
    onDraftChange,
    onSend,
    onSteer: noop,
    onQueue: noop,
    onStop: noop,
    busy: false,
    steering: false,
    submissionPreparing: false,
    queuedCount: 0,
    disabled: false,
    statusLabel: "",
    modelPickerOpen: false,
    selectedModel: { providerID: "openai", modelID: "gpt" },
    sessionId: "ses_current",
    onModelPickerOpenChange: noop,
    onModelChange: noop,
    attachments: [],
    onAttachFiles: noop,
    onRemoveAttachment: noop,
    attachmentsEnabled: true,
    attachmentsDisabledReason: null,
    modelVariantLabel: "",
    modelVariant: null,
    onModelVariantChange: noop,
    agentLabel: "",
    selectedAgent: null,
    listAgents: asyncEmpty,
    onSelectAgent: noop,
    listCommands: asyncEmpty,
    recentFiles: [],
    searchFiles: asyncEmpty,
    onInsertMention: noop,
    onPasteText: noop,
    onUnsupportedFileLinks: noop,
    pastedText: [],
    onExpandPastedText: noop,
    onRemovePastedText: noop,
  };
}

async function mountComposer(initial = "", overrides: Partial<ComposerProps> = {}, mentionableAgents?: SessionExtensions["mentionableAgents"], engineCatalog: EngineCatalog | null = null) {
  const host = document.createElement("div");
  document.body.append(host);
  const drafts: string[] = [];
  const opened: string[] = [];
  const sent: string[] = [];
  let current = initial;
  let setExternalDraft: (value: string) => void = () => {};
  const Nothing = () => null;
  const Passthrough = ({ children }: { children: React.ReactNode }) => children;
  const extensions: SessionExtensions = {
    SidebarSection: Nothing,
    HeaderTitle: Passthrough,
    Greeting: Nothing,
    ProposalCard: Nothing,
    TranscriptFooter: Nothing,
    Panel: Nothing,
    proposalCards: Boolean(mentionableAgents),
    ownedSessionIds: new Set(),
    hiddenSidebarSessionIds: new Set(),
    composerPlaceholders: new Map(),
    mentionableAgents,
  };
  function Harness() {
    const [draft, setDraft] = useState(initial);
    setExternalDraft = (value) => { current = value; setDraft(value); };
    return (
      <QueryClientProvider client={new QueryClient()}>
        <SessionExtensionsProvider value={extensions}>
          <SessionReferenceProvider inventories={inventories} onOpenReference={(reference) => opened.push(reference.sessionId)}>
            <CloudEngineCatalogContext.Provider value={engineCatalog}>
              <ReactSessionComposer {...composerProps(draft, (value) => { current = value; drafts.push(value); setDraft(value); }, () => sent.push(current))} {...overrides} />
            </CloudEngineCatalogContext.Provider>
          </SessionReferenceProvider>
        </SessionExtensionsProvider>
      </QueryClientProvider>
    );
  }
  const root = createRoot(host);
  await act(async () => { root.render(<Harness />); });
  await settle();
  const editor = host.querySelector<HTMLElement>("[contenteditable='true']");
  if (!editor) throw new Error("composer editor did not mount");
  /**
   * Type at the end of the draft. Happy DOM has no native text input, so the
   * draft is set and the editor rebuilds it with the caret at the end, which
   * runs the same caret-query path as a keystroke.
   */
  const typeText = async (_editor: HTMLElement, text: string) => {
    editor.focus();
    await act(async () => { setExternalDraft(current + text); });
    await settle();
  };
  return { host, editor, drafts, opened, sent, root, draft: () => current, typeText };
}

async function press(editor: HTMLElement, key: string) {
  await act(async () => {
    editor.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await settle();
}

async function paste(editor: HTMLElement, text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  await act(async () => {
    editor.focus();
    lexical.getNearestEditorFromDOMNode(editor)?.update(() => { lexical.$getRoot().selectEnd(); }, { discrete: true });
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await settle();
}

const status = () => document.querySelector<HTMLElement>("[data-composer-suggestions] [role='status']");
const options = () => [...document.querySelectorAll<HTMLElement>("[data-session-reference-menu] [role='option']")];

test("# opens the task picker, filters fuzzily, and Enter inserts a stable reference", async () => {
  const view = await mountComposer();
  await view.typeText(view.editor, "compare #");
  // Recent tasks, never the current one or tasks from an unavailable workspace.
  expect(options().map((option) => option.textContent)).toEqual([
    expect.stringContaining("Fix login bug"),
    expect.stringContaining("Pricing page"),
  ]);
  expect(options()[0]?.textContent).toContain("Website");

  await view.typeText(view.editor, "prcng");
  expect(options().map((option) => option.title)).toEqual(["Pricing page"]);

  await press(view.editor, "Enter");
  expect(view.draft()).toBe("compare [session ws_1 ses_pricing Pricing page] ");
  expect(options()).toHaveLength(0);
  expect(view.sent).toHaveLength(0);
  const chip = view.editor.querySelector<HTMLElement>("[data-session-reference-session]");
  expect(chip?.textContent).toContain("Pricing page");

  // Clicking the chip opens the referenced task.
  await act(async () => {
    chip?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    chip?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(view.opened).toEqual(["ses_pricing"]);
  await act(async () => { view.root.unmount(); });
});

test("inline mentions ignore hashes and dismiss only the current at sign", async () => {
  const view = await mountComposer("", { inlineSuggestions: true });
  const popup = () => document.querySelector("[data-composer-suggestions]");
  const mentionOptions = () => document.querySelectorAll('[aria-label="Mentions"] [role="option"]');
  await view.typeText(view.editor, "#pricing");
  expect(popup()).toBeNull();
  await view.typeText(view.editor, " @pricing");
  expect(mentionOptions()[0]?.textContent).toContain("Pricing page");
  await press(view.editor, "Escape");
  await view.typeText(view.editor, " page");
  expect(popup()).toBeNull();
  await view.typeText(view.editor, " @pricing page");
  expect(mentionOptions()).toHaveLength(1);
  await press(view.editor, "Enter");
  expect(view.draft()).toBe("#pricing @pricing page [session ws_1 ses_pricing Pricing page] ");
  expect(view.editor.querySelector("[data-session-reference-session]")?.textContent).toContain("Pricing page");
  await view.typeText(view.editor, "@zzqxxzzq");
  expect(popup()).toBeNull();
  await press(view.editor, "Enter");
  expect(view.sent).toHaveLength(1);
  await act(async () => { view.root.unmount(); });
});

test("Enter sends prose after a file name instead of inserting a file chip", async () => {
  const view = await mountComposer("", {
    inlineSuggestions: true,
    searchFiles: async () => ["weekly-notes.txt"],
  });
  await view.typeText(view.editor, "@weekly-notes.txt");
  expect(document.querySelector('[aria-label="Mentions"] [role="option"]')?.textContent).toContain("weekly-notes.txt");
  await view.typeText(view.editor, " please summarise");
  expect(document.querySelector("[data-composer-suggestions]")).toBeNull();
  await press(view.editor, "Enter");
  expect(view.sent).toEqual(["@weekly-notes.txt please summarise"]);
  await act(async () => { view.root.unmount(); });
});

const reportSkill = {
  name: "Weekly report", trigger: "weekly-report", path: "", origin: "openwork-connect" as const,
  marketplaceName: "Library", connectCapabilityName: "plugin:reports:weekly",
};

test("pasting a slash skill before opening the picker sends the same skill with the following instructions", async () => {
  const view = await mountComposer("", { listSkills: async () => [reportSkill] });
  try {
    await paste(view.editor, "/weekly-report summarize the December batch");
    const expected = "[connect-skill weekly-report|Weekly report|Library|plugin:reports:weekly] summarize the December batch";
    expect(view.draft()).toBe(expected);
    expect(view.editor.querySelector("[data-composer-badge]")?.textContent).toBe("Weekly report");
    await press(view.editor, "Enter");
    expect(view.sent).toEqual([expected]);
  } finally {
    await act(async () => { view.root.unmount(); });
  }
});

test("Enter after a paste waits for the local skill and preserves edits to its arguments", async () => {
  const commands = Promise.withResolvers<Awaited<ReturnType<ComposerProps["listCommands"]>>>();
  const view = await mountComposer("", { inlineSuggestions: true, listCommands: () => commands.promise });
  try {
    await paste(view.editor, "/weekly-report summarize");
    await view.typeText(view.editor, " yesterday");
    await press(view.editor, "Enter");
    expect(view.sent).toEqual([]);
    await act(async () => { commands.resolve([{ id: "weekly", name: "weekly-report", source: "skill" }]); });
    await settle();
    expect(view.sent).toEqual(["[skill weekly-report] summarize yesterday"]);
  } finally {
    await act(async () => { view.root.unmount(); });
  }
});

test("a delayed skill lookup never sends changes made after pressing Enter", async () => {
  const skills = Promise.withResolvers<typeof reportSkill[]>();
  const view = await mountComposer("", { listSkills: () => skills.promise });
  try {
    await paste(view.editor, "/weekly-report summarize");
    await press(view.editor, "Enter");
    await view.typeText(view.editor, " today");
    await act(async () => { skills.resolve([reportSkill]); });
    await settle();
    expect(view.sent).toEqual([]);
    expect(view.draft()).toEndWith(" summarize today");
  } finally {
    await act(async () => { view.root.unmount(); });
  }
});

test("an actual command keeps its arguments even when a skill has the same name", async () => {
  const view = await mountComposer("", {
    listCommands: async () => [{ id: "weekly", name: "weekly-report", source: "command" }],
    listSkills: async () => [reportSkill],
  });
  try {
    await paste(view.editor, "/weekly-report summarize this week");
    expect(view.editor.querySelector("[data-composer-badge]")).toBeNull();
    await press(view.editor, "Enter");
    expect(view.sent).toEqual(["/weekly-report summarize this week"]);
  } finally {
    await act(async () => { view.root.unmount(); });
  }
});

test("pasting just a skill leaves the same space for typing as picking it", async () => {
  const view = await mountComposer("", {
    inlineSuggestions: true,
    listCommands: async () => [{ id: "weekly", name: "weekly-report", source: "skill" }],
  });
  try {
    await paste(view.editor, "/weekly-report");
    expect(view.draft()).toBe("[skill weekly-report] ");
    expect(document.querySelector("[data-composer-suggestions]")).toBeNull();
  } finally {
    await act(async () => { view.root.unmount(); });
  }
});

test("slash Escape applies to one trigger and Enter sends when the next trigger has no match", async () => {
  const view = await mountComposer("", {
    inlineSuggestions: true,
    listCommands: async () => [
      { id: "skill", name: "analytics-dashboard", source: "skill" },
      { id: "command", name: "analyze", source: "command" },
    ],
  });
  const slashOptions = () => [...document.querySelectorAll('[aria-label="Commands"] [role="option"]')];
  await view.typeText(view.editor, "hello /analy");
  expect(slashOptions().map((option) => option.textContent)).toEqual([expect.stringContaining("/analytics-dashboard")]);
  await press(view.editor, "Escape");
  await view.typeText(view.editor, "tics dash");
  expect(slashOptions()).toHaveLength(0);
  await view.typeText(view.editor, " /analy");
  expect(slashOptions()).toHaveLength(1);
  await view.typeText(view.editor, " zzxyz");
  expect(slashOptions()).toHaveLength(0);
  await press(view.editor, "Enter");
  expect(view.sent).toEqual(["hello /analytics dash /analy zzxyz"]);
  await act(async () => { view.root.unmount(); });
});

test("arrow keys move through results and Escape dismisses without inserting", async () => {
  const view = await mountComposer();
  await view.typeText(view.editor, "#");
  expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
  await press(view.editor, "ArrowDown");
  expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
  await press(view.editor, "ArrowDown");
  expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
  await press(view.editor, "ArrowUp");
  expect(options()[1]?.getAttribute("aria-selected")).toBe("true");

  await press(view.editor, "Escape");
  expect(options()).toHaveLength(0);
  expect(view.draft()).toBe("#");
  await act(async () => { view.root.unmount(); });
});

test("Markdown headings stay plain text; a # query without a match shows a hint and Enter still sends", async () => {
  const view = await mountComposer();
  await view.typeText(view.editor, "# ");
  expect(options()).toHaveLength(0);
  expect(status()).toBeNull();
  await view.typeText(view.editor, "Notes ##");
  expect(status()).toBeNull();
  await view.typeText(view.editor, " #zzqx");
  expect(options()).toHaveLength(0);
  expect(status()?.textContent).toContain("No tasks match");
  await press(view.editor, "Enter");
  expect(view.draft()).toBe("# Notes ## #zzqx");
  expect(view.sent).toEqual(["# Notes ## #zzqx"]);
  await act(async () => { view.root.unmount(); });
});

test("task names with spaces: the list stays open through spaces and picks the matching task", async () => {
  const view = await mountComposer();
  await view.typeText(view.editor, "see #fix");
  expect(options().map((option) => option.title)).toEqual(["Fix login bug"]);
  await view.typeText(view.editor, " login");
  expect(options().map((option) => option.title)).toEqual(["Fix login bug"]);
  await view.typeText(view.editor, " bug");
  expect(options().map((option) => option.title)).toEqual(["Fix login bug"]);
  await press(view.editor, "Enter");
  expect(view.draft()).toBe("see [session ws_1 ses_login Fix login bug] ");
  expect(status()).toBeNull();
  await act(async () => { view.root.unmount(); });
});

test("after Escape the list stays closed while typing, and the next # opens it again", async () => {
  const view = await mountComposer();
  await view.typeText(view.editor, "#");
  expect(options().length).toBeGreaterThan(0);
  await press(view.editor, "Escape");
  await view.typeText(view.editor, "pri");
  expect(options()).toHaveLength(0);
  expect(status()).toBeNull();
  await view.typeText(view.editor, "cing then ");
  await view.typeText(view.editor, "#pri");
  expect(options().map((option) => option.title)).toEqual(["Pricing page"]);
  await act(async () => { view.root.unmount(); });
});

test("outside a page that can resolve tasks, # never opens the picker", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  let draft = "";
  const root = createRoot(host);
  const render = () => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <ReactSessionComposer {...composerProps(draft, (value) => { draft = value; }, noop)} />
    </QueryClientProvider>,
  );
  await act(async () => { render(); });
  await settle();
  draft = "#";
  await act(async () => { render(); });
  await settle();
  expect(options()).toHaveLength(0);
  await act(async () => { root.unmount(); });
});

test("model and effort edits wait for a session's bound model instead of editing an unrelated fallback", async () => {
  const edits: string[] = [];
  const controls = () => {
    if (!capturedModelControls) throw new Error("Model controls did not render");
    return capturedModelControls;
  };
  for (const pending of [true, false]) {
    const mounted = await mountComposer("", {
      modelSelectionPending: pending,
      onModelVariantChange: (value) => edits.push(`effort:${value}`),
      onModelChange: (model) => edits.push(`model:${model.modelID}`),
    });
    expect(Boolean(controls().disabled)).toBe(pending);
    await act(async () => {
      controls().onBehaviorChange?.("low");
      controls().onChange({ providerID: "remote-provider", modelID: "launch-model" });
    });
    expect(edits).toEqual(pending ? [] : ["effort:low", "model:launch-model"]);
    await act(async () => mounted.root.unmount());
    mounted.host.remove();
  }
});

test.each([false, true])("passes the Cloud engine's model failure to the picker (existing chat: %s) without hiding computers", async (existing) => {
  const catalog = {
    cloudCatalogState: "error",
    cloudCatalogMessage: "Couldn’t load models. Try again.",
    onRetryCloudCatalog: noop,
  } satisfies EngineCatalog;
  const view = await mountComposer("Retained draft", {
    sessionId: existing ? "ses_current" : undefined,
    cloudModelCatalog: existing,
    runModeControl: <button type="button" data-fixture-computer>Choose computer</button>,
  }, undefined, catalog);
  try {
    expect(capturedModelControls).toMatchObject({ cloudCatalog: existing, ...catalog });
    expect(view.host.querySelector("[data-fixture-computer]")).not.toBeNull();
    expect(view.editor.textContent).toContain("Retained draft");
  } finally {
    await act(async () => { view.root.unmount(); });
    view.host.remove();
  }
});

test.each([
  { sessionId: "ses_current", cloudCatalogOutage: true, allowed: true },
  { sessionId: undefined, cloudCatalogOutage: true, allowed: false },
  { sessionId: "ses_current", cloudCatalogOutage: false, allowed: false },
])("a catalog failure permits only an existing chat during a temporary outage: %j", async ({ sessionId, cloudCatalogOutage, allowed }) => {
  const catalog = { cloudCatalogState: "error", cloudCatalogOutage, onRetryCloudCatalog: noop } satisfies EngineCatalog;
  const view = await mountComposer("", {
    sessionId, selectedModel: { providerID: "openwork", modelID: "gwm_current" },
  }, undefined, catalog);
  try {
    await view.typeText(view.editor, "Keep going");
    await press(view.editor, "Enter");
    expect(view.sent).toEqual(allowed ? ["Keep going"] : []);
    expect(capturedModelControls).toMatchObject({ cloudCatalogState: "error", onRetryCloudCatalog: noop });
  } finally {
    await act(async () => { view.root.unmount(); });
    view.host.remove();
  }
});

test("a sent reference shows the current title and opens the task; a missing task is marked unavailable", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const opened: string[] = [];
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <SessionReferenceProvider inventories={inventories} onOpenReference={(reference) => opened.push(reference.sessionId)}>
        {/* Saved before a rename: the chip follows the task, not the old title. */}
        <SessionReferenceChip reference={{ workspaceId: "ws_1", sessionId: "ses_login", title: "Old title" }} />
        <SessionReferenceChip reference={{ workspaceId: "ws_1", sessionId: "ses_deleted", title: "Deleted task" }} />
        <SessionReferenceChip reference={{ workspaceId: "ws_private", sessionId: "ses_secret", title: "Login secrets" }} />
      </SessionReferenceProvider>,
    );
  });
  const link = host.querySelector<HTMLAnchorElement>("a[data-session-reference]");
  expect(link?.textContent).toContain("Fix login bug");
  expect(link?.getAttribute("href")).toBe("/workspace/ws_1/session/ses_login");
  await act(async () => { link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); });
  expect(opened).toEqual(["ses_login"]);

  expect(host.querySelectorAll("a[data-session-reference]")).toHaveLength(1);
  const unavailable = [...host.querySelectorAll<HTMLElement>("[data-composer-badge='session']")].filter((chip) => !chip.closest("a"));
  expect(unavailable.map((chip) => chip.textContent)).toEqual(["Deleted taskUnavailable", "Login secretsUnavailable"]);
  await act(async () => { root.unmount(); });
});

test("@ mentions list active personal agents across spaces and insert an inline agent chip", async () => {
  const view = await mountComposer("", { inlineSuggestions: true }, [
    { id: "pga_sales", name: "Sales Coach", routineCount: 1, paused: false },
    { id: "pga_videos", name: "Release videos", routineCount: 1, paused: true },
  ]);
  const mentionOptions = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Mentions"] [role="option"]')];

  await view.typeText(view.editor, "check @Sales Coach");
  expect(mentionOptions()).toHaveLength(1);
  expect(mentionOptions()[0]?.textContent).toContain("Sales Coach");
  expect(mentionOptions()[0]?.querySelector("[data-agent-face]")).not.toBeNull();

  await press(view.editor, "Enter");
  expect(view.draft()).toBe("check [personal-agent pga_sales Sales Coach] ");
  expect(view.sent).toHaveLength(0);
  const badge = view.editor.querySelector<HTMLElement>("[data-composer-badge='personal-agent']");
  expect(badge?.textContent).toContain("Sales Coach");
  await act(async () => { view.root.unmount(); });
  view.host.remove();
});
