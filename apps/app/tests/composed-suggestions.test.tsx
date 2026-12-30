import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { compose, createPartHost, PublicParts, type UI } from "@openwork/ui/modules";
import type { PickerComputer } from "@openwork/types/computer-picker";
import type { ReactSessionComposer } from "../src/react-app/domains/session/surface/composer/composer";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";
import { interceptRequests } from "./composition-fetch";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const cleanups: (() => Promise<void>)[] = [];
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

type Props = Parameters<typeof ReactSessionComposer>[0];
type Suggestions = NonNullable<UI["composer"]>["suggestions"];
const noop = () => {};
const empty = async () => [];
const machine: PickerComputer = {
  id: "private-machine", name: "Private laptop", kind: "desktop", provider: "openwork_desktop", platform: "darwin",
  online: true, host: null, selectable: true, lastActiveAt: null, lastInteractedAt: null, unavailableReason: null,
};
const files = ["private folder/report.txt"];
const agents: Props["listAgents"] = async () => [{ name: "private-helper", mode: "all", permission: [], options: {} }];
const inventories = [
  { workspaceId: "ws_private", workspaceTitle: "Private workspace", available: true, sessions: [
    { id: "ses_current", title: "Current task" },
    { id: "ses_private", title: "Private task", time: { updated: 200, archived: 201 } },
  ] },
  { workspaceId: "ws_hidden", available: false, sessions: [{ id: "ses_hidden", title: "Hidden task" }] },
];
const mentionableAgents = [
  { id: "private-coach", name: "Private coach" },
  { id: "private-paused", name: "Private paused", paused: true },
];

function resolve(suggestions: Suggestions) {
  const app = { id: "desk", name: "Desk", version: "1" };
  return compose({ ...app, sources: [{
    ...app, entry: "client.tsx", files: [], digest: "fixture", features: {}, permissions: [],
    exports: { composer: { suggestions } },
  }] }, { app, workspaceId: "team", recording: false });
}

function find(selector: string) {
  const match = document.querySelector<HTMLElement>(selector);
  if (!match) throw new Error("Missing " + selector);
  return match;
}
const popup = "[data-composer-suggestions]";
const list = () => find(popup + ' [role="listbox"]');
const options = () => [...list().querySelectorAll<HTMLButtonElement>('[role="option"]')];
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const settle = async () => { await act(async () => { await frame(); await frame(); await frame(); }); };

async function mount(overrides: Partial<Props> = {}) {
  const { createRoot } = await import("react-dom/client");
  await import("@lexical/react/LexicalComposer.js");
  const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
  const { SessionReferenceProvider } = await import("../src/components/chat/session-reference-context");
  const { useSessionExtensions, SessionExtensionsProvider } = await import("../src/react-app/kernel/session-extensions");
  const requests = interceptRequests(async () => Response.json({}));
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const environment = { host: createPartHost(), observedElements: new Set() };
  const sent = mock(noop);
  const insert = mock<Props["onInsertMention"]>(noop);
  const select = mock<(id: string) => void>(noop);
  const computerMentions = {
    selectedId: "selected", onSelect: select, computers: [
      machine, { ...machine, name: "Blocked machine", id: "blocked", selectable: false },
      { ...machine, name: "Selected machine", id: "selected" },
    ],
  };
  let current = "";
  let changeDraft: (value: string) => void;
  function Session({ disabled }: { disabled: boolean }) {
    const extensions = useSessionExtensions();
    const [draft, setDraft] = useState("");
    current = draft;
    changeDraft = setDraft;
    return (
      <SessionExtensionsProvider value={{ ...extensions, mentionableAgents }}>
        <SessionReferenceProvider inventories={inventories} onOpenReference={noop}>
          <ReactSessionComposer
            draft={draft} mentions={{}} onDraftChange={setDraft} onSend={sent} onStop={noop} onQueue={noop} onSteer={noop}
            disabled={disabled} busy={false} steering={false} submissionPreparing={false} queuedCount={0} statusLabel=""
            modelPickerOpen={false} selectedModel={{ providerID: "test", modelID: "test" }} sessionId="ses_current" registeredSession
            onModelPickerOpenChange={noop} onModelChange={noop} attachments={[]} onAttachFiles={noop} onRemoveAttachment={noop}
            attachmentsEnabled attachmentsDisabledReason={null} modelVariantLabel="" modelVariant={null} onModelVariantChange={noop}
            agentLabel="" selectedAgent={null} onSelectAgent={noop} listAgents={agents} listCommands={empty} searchFiles={empty}
            onInsertMention={insert} recentFiles={files} inlineSuggestions computerMentions={computerMentions}
            pastedText={[]} onPasteText={noop} onExpandPastedText={noop} onRemovePastedText={noop} onUnsupportedFileLinks={noop}
            {...overrides} />
        </SessionReferenceProvider>
      </SessionExtensionsProvider>
    );
  }
  async function show(changes: Suggestions = {}, disabled = false) {
    const { report, parts } = resolve(changes);
    expect(report.features.some(feature => feature.error)).toBe(false);
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <PublicParts environment={environment} plan={parts}><Session disabled={disabled} /></PublicParts>
        </QueryClientProvider>,
      );
    });
    return inspectPresentation(report.tree, environment.host);
  }
  cleanups.push(async () => {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    requests.mockRestore();
  });
  await show();
  await settle();
  const editor = find('[data-composer-editor][contenteditable="true"]');
  const { $getRoot, getNearestEditorFromDOMNode } = await import("lexical");
  const lexical = getNearestEditorFromDOMNode(editor);
  if (!lexical) throw new Error("Missing Lexical editor");
  const type = async (text: string) => {
    await act(async () => { editor.focus(); changeDraft(text); });
    // Happy DOM does not move the caret after a programmatic draft update.
    await act(async () => {
      lexical.update(() => { $getRoot().selectEnd(); }, { discrete: true });
    });
    await settle();
  };
  async function key(key: string, target = editor) {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    await settle();
  }
  return { show, type, key, editor, sent, draft: () => current, insert, select, host: environment.host };
}

test("slash changes retain the highlighted result, native descriptions and Lexical caret through selective restore", async () => {
  const ui = await mount({ listCommands: async () => [
    { id: "private-first", name: "private-first", source: "command" },
    { id: "private-skill", name: "private-skill", source: "skill", description: "Private instructions" },
  ] });
  await ui.type("/");
  const [command, skill] = options();
  expect(skill.querySelector(".lucide-terminal")).not.toBeNull();
  await act(async () => { skill.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
  expect(skill.getAttribute("aria-selected")).toBe("true");
  const received: object[] = [];
  const slash = {
    label: "Actions", showDescription: false, showIcon: false,
    after: [{ id: "hint", render: (props: object) => { received.push(props); return <button type="button" data-help="">Help</button>; } }],
  };
  const inspected = await ui.show({ slash });
  expect(received).toContainEqual({ label: "Actions", showIcon: false, showDescription: false });
  expect(JSON.stringify([received, inspected])).not.toMatch(/private/i);
  expect(list().getAttribute("aria-label")).toBe("Actions");
  expect(list().children.length).toBe(2);
  expect(command.querySelector("svg")).toBeNull();
  expect(skill.title).toBe("Private instructions");
  expect(skill.querySelector(".sr-only")?.textContent).toBe(skill.title);
  expect(document.activeElement).toBe(ui.editor);
  const help = find("[data-help]");
  expect(help.closest('[role="listbox"]')).toBeNull();
  await ui.key("Enter", help);
  expect(ui.draft()).toBe("/");
  await ui.show({ slash: { showDescription: false } });
  expect(options()[1]).toBe(skill);
  expect(skill.querySelector(".lucide-terminal")).not.toBeNull();
  expect(skill.querySelector(".sr-only")).not.toBeNull();
  expect(document.querySelector("[data-help]")).toBeNull();
  await ui.show({});
  expect(skill.querySelector(".sr-only")).toBeNull();
  expect(options()[1]).toBe(skill);
  await ui.key("ArrowUp");
  expect(command.getAttribute("aria-selected")).toBe("true");
  await ui.key("ArrowDown");
  await ui.key("Tab");
  expect(ui.draft()).toBe("[skill private-skill] ");
  expect(ui.sent).not.toHaveBeenCalled();
});

test("mixed @ results keep their ordering, native labels, blocked state and focus while presentation changes independently", async () => {
  const ui = await mount();
  await ui.type("Check @");
  const [person, paused, computer, agent, file, task] = options();
  expect(options()).toHaveLength(6);
  expect(list().textContent).not.toMatch(/Current task|Hidden task|Blocked machine|Selected machine/);
  expect(person.title).toBe("Private coach");
  expect(computer.dataset.computerId).toBe(machine.id);
  expect(agent.textContent).toContain("@Private-helper");
  expect(file.textContent).toContain(files[0]);
  expect(task.title).toBe("Private task");
  const observed: object[] = [];
  const after = [{ id: "badge", render: (props: object) => { observed.push(props); return <span data-note="">Tip</span>; } }];
  const changes = {
    mention: {
      label: "References",
      personalAgent: { label: "Assistant", showAvatar: false, after },
      computer: { showIcon: false, after },
      agent: { label: "Helper", showIcon: false, after },
      file: { label: "Document", showIcon: false, after },
    },
    task: { showUpdated: false, showIcon: false, after },
  };
  const inspected = await ui.show(changes);
  expect(JSON.stringify([observed, inspected])).not.toMatch(/private|blocked machine|selected machine|check @/i);
  expect(document.querySelectorAll("[data-note]")).toHaveLength(5);
  expect(list().querySelector("[data-note]")).toBeNull();
  expect(list().getAttribute("aria-label")).toBe("References");
  expect(list().children.length).toBe(6);
  for (const row of options()) {
    expect(row.parentElement).toBe(list());
    expect(row.tabIndex).toBe(-1);
    expect(row.querySelector("button, input, a, svg, img, [data-agent-face]")).toBeNull();
  }
  expect(person.textContent).toContain("Assistant");
  expect(paused.textContent).toContain("Paused by an admin");
  expect(paused.textContent).not.toContain("Assistant");
  expect(agent.textContent).toContain("Helper");
  expect(file.textContent).toContain("Document");
  expect(task.textContent).toContain("Private workspace");
  expect(task.textContent).toContain("Archived");
  expect(task.querySelector(".tabular-nums")).toBeNull();
  await ui.show(changes, true);
  expect(ui.host.inactive("composer.suggestions.mention.file")).toBe(1);
  expect(document.querySelector("[data-note]")).toBeNull();
  expect(person.querySelector("[data-agent-face]")).not.toBeNull();
  expect(computer.querySelector("svg")).not.toBeNull();
  expect(task.querySelector(".tabular-nums")).not.toBeNull();
  await ui.show({ ...changes, mention: { ...changes.mention, agent: {} } });
  expect(options()[3]).toBe(agent);
  expect(agent.querySelector("svg")).not.toBeNull();
  expect(file.querySelector("svg")).toBeNull();
  expect(options()[4]).toBe(file);
  expect(document.activeElement).toBe(ui.editor);
  await act(async () => file.click());
  expect(ui.insert).toHaveBeenCalledTimes(1);
  expect(ui.insert).toHaveBeenCalledWith("file", files[0], "Check @private%20folder/report.txt ");
  expect(ui.select).not.toHaveBeenCalled();
  expect(ui.sent).not.toHaveBeenCalled();
});

test("multi-word computer, personal agent and regular agent completions keep distinct native callbacks", async () => {
  const ui = await mount();
  await ui.show({ mention: {
    personalAgent: { label: "Assistant" }, computer: { showIcon: false }, agent: { label: "Helper" },
    file: { before: [{ id: "hint", render: () => <span data-file-hint="" /> }] },
  } });
  await ui.type("Use @Private laptop");
  expect(options()).toHaveLength(1);
  expect(document.querySelector("[data-file-hint]")).toBeNull();
  await ui.key("Enter");
  expect(ui.select).toHaveBeenCalledWith(machine.id);
  expect(ui.draft()).toBe("Use ");
  await ui.type("Call @Private coach");
  const person = options()[0];
  await act(async () => {
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    person.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    person.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(ui.draft()).toBe("Call [personal-agent private-coach Private coach] ");
  await ui.type("Ask @private-helper");
  expect(options()[0].textContent).toContain("Helper");
  await ui.key("Enter");
  expect(ui.insert).toHaveBeenCalledWith("agent", "private-helper", "Ask ");
  expect(ui.insert).toHaveBeenCalledTimes(1);
  expect(ui.select).toHaveBeenCalledTimes(1);
  expect(ui.sent).not.toHaveBeenCalled();
});

test.each([true, false])("the same task choices preserve scoped references in inline and legacy menus (inline %s)", async inline => {
  const ui = await mount({ inlineSuggestions: inline });
  await ui.type("See " + (inline ? "@" : "#") + "private task");
  const [task] = options();
  expect(task.querySelector("img")).not.toBeNull();
  expect(task.querySelector(".tabular-nums")).not.toBeNull();
  await ui.show({ task: { showIcon: false, showUpdated: false, list: { label: "Related tasks" } } });
  expect(list().getAttribute("aria-label")).toBe(inline ? "Mentions" : "Related tasks");
  expect(options()[0]).toBe(task);
  expect(task.querySelector("img, .tabular-nums")).toBeNull();
  expect(task.textContent).toContain("Archived");
  await ui.show({ task: { showIcon: false } });
  expect(task.querySelector(".tabular-nums")).not.toBeNull();
  expect(task.querySelector("img")).toBeNull();
  await act(async () => task.click());
  expect(ui.draft()).toBe("See [session ws_private ses_private Private task] ");
  expect(ui.sent).not.toHaveBeenCalled();
});

test("empty states retain status semantics and Escape dismisses without editing", async () => {
  const ui = await mount({ inlineSuggestions: false });
  await ui.show({ slash: { status: { label: "Try a different command" } }, task: { empty: { label: "Try a different task" } } });
  await ui.type("/nothing");
  expect(find(popup + ' [role="status"]').textContent).toBe("Try a different command");
  await ui.key("Escape");
  expect(ui.draft()).toBe("/nothing");
  await ui.type("See #nothing");
  expect(find(popup + ' [role="status"]').textContent).toBe("Try a different task");
  await ui.show();
  expect(find(popup + ' [role="status"]').textContent).toContain("No tasks match");
  await ui.key("Escape");
  expect(document.querySelector(popup)).toBeNull();
  expect(ui.draft()).toBe("See #nothing");
  expect(ui.sent).not.toHaveBeenCalled();
});

test("a late slash result cannot reopen a dismissed menu or replace the edited draft", async () => {
  const request = Promise.withResolvers<Awaited<ReturnType<Props["listCommands"]>>>();
  const ui = await mount({ inlineSuggestions: false, listCommands: () => request.promise });
  const states: boolean[] = [];
  await ui.show({
    slash: { status: { after: [{ id: "progress", render: ({ loading }) => { states.push(loading); return null; } }] } },
  });
  await ui.type("/private");
  expect(states).toContain(true);
  await ui.key("Escape");
  await ui.type("Keep this text");
  await act(async () => { request.resolve([{ name: "private", id: "private", source: "command" }]); });
  await settle();
  expect(document.querySelector(popup)).toBeNull();
  expect(ui.draft()).toBe("Keep this text");
  expect(ui.sent).not.toHaveBeenCalled();
});

test("untyped changes cannot own suggestions, supply names or actions, or inject a component into an option", () => {
  for (const invalid of [
    { slash: { render: noop } }, { slash: { visible: false } }, { task: { wrap: noop } },
    { task: { label: "Changed task" } }, { mention: { file: { action: noop } } },
    { mention: { agent: { icon: () => <button /> } } }, { mention: { computer: { showIcon: "yes" } } },
  ]) {
    const { report, parts } = resolve(invalid as Suggestions);
    expect(report.features[0]?.error).toBeDefined();
    expect(parts.size).toBe(0);
  }
});
