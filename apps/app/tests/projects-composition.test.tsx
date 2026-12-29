import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { UI } from "@openwork/ui/modules";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { ProjectInfo, ProjectChatList } = await import("../src/react-app/domains/session/chat/project-details");
const { ProjectDialog, GroupCreationContent } = await import("../src/react-app/domains/session/sidebar/project-dialog");
const { Dialog, DialogContent } = await import("../src/components/ui/dialog");
const { setSessionGroupSyncHandler, useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
const { CreateWorkspaceModal } = await import("../src/react-app/domains/workspace/create-workspace-modal");
const { RenameWorkspaceModal } = await import("../src/react-app/domains/workspace/rename-workspace-modal");
const { t } = await import("../src/i18n");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  environment = { host: createPartHost() };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});
afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function mount(view: ReactNode) {
  await act(async () => root.render(<PublicParts environment={environment}>{view}</PublicParts>));
}
async function edit(projects: NonNullable<UI["projects"]>) {
  const app = { id: "office", name: "Office", version: "1" };
  const { report, parts } = compose({
    ...app, sources: [{ ...app, entry: "client.tsx", digest: "fixture", files: [], permissions: [], features: {}, exports: { projects } }],
  }, { app, workspaceId: "test", recording: false });
  expect(report.features.some(feature => feature.error)).toBe(false);
  await act(async () => environment.host.commit(parts));
  return report;
}
function button(text: string) {
  const element = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes(text));
  if (!element) throw new Error("No button for " + text);
  return element;
}
function input() {
  const element = document.querySelector("input");
  if (!element) throw new Error("No input");
  return element;
}
async function typeName(field: HTMLInputElement, name: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, name);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("project info and history support slot reordering, nested chat actions and selective restore without exposing project data", async () => {
  const open = mock((_id: string) => {});
  const project = {
    name: "Private name", folder: "/private/folder", open,
    chats: [{ chat: { id: "top-id", title: "Private chat" }, children: [{ id: "child-id", title: "Private followup" }] }],
  };
  await mount(<><ProjectInfo project={project} /><ProjectChatList project={project} /></>);
  const original = container.innerHTML;
  const seen: object[] = [];
  const info = {
    render: ({ slots }) => <header>{slots.status}{slots.heading}</header>,
    heading: { icon: () => <i data-custom-icon /> },
    status: { label: "Folder ready", after: [{ id: "check", render: props => { seen.push(props); return null; } }] },
  } satisfies NonNullable<UI["projects"]>["info"];
  const report = await edit({ info, history: {
    heading: { label: "Conversations" },
    chat: {
      action: ({ invoke }) => { invoke(); invoke(); },
      wrap: ({ children, side }) => <div data-side={side}>{children}</div>,
      name: { after: [{ id: "badge", render: props => { seen.push(props); return props.side ? "Child" : null; } }] },
    },
  } });
  expect(container.querySelector("header > p + h2 [data-custom-icon]")).toBeTruthy();
  expect(container.querySelector("header p")?.getAttribute("title")).toBe(project.folder);
  expect(container.querySelector("h3")?.textContent).toBe("Conversations");
  expect(container.querySelector("li > ul [data-side=true]")?.textContent).toContain("Child");
  expect(seen).toContainEqual({ connected: true, label: "Folder ready" });
  expect(seen).toContainEqual({ side: true });
  expect(JSON.stringify([seen, report])).not.toMatch(/Private|private\/folder|child-id|top-id/);
  await act(async () => button("Private followup").click());
  expect(open.mock.calls).toEqual([["child-id"]]);
  await edit({ info });
  expect(container.querySelector("header p")?.textContent).toBe("Folder ready");
  expect(container.querySelector("h3")?.textContent).toBe(t("projects.chats"));
  expect(container.querySelector("[data-side]")).toBeNull();
  await edit({});
  expect(container.innerHTML).toBe(original);
  await act(async () => button("Private chat").click());
  expect(open.mock.calls).toEqual([["child-id"], ["top-id"]]);
});

test("project settings and paged archive keep native access checks and private titles across edits", async () => {
  const open = mock((_id: string) => {});
  const openSettings = mock(() => {});
  const restore = mock((_id: string) => {});
  const archived = Array.from({ length: 51 }, (_, index) => ({ id: "row-" + index, title: "Private conversation " + index }));
  const project = { name: "Group", chats: [], archived, open, openSettings, restore };
  const view = <><ProjectInfo project={project} /><ProjectChatList project={project} /></>;
  await act(async () => root.render(view));
  const settings = container.querySelector<HTMLButtonElement>("h2 button");
  expect(settings?.getAttribute("aria-label")).toBe(t("project_settings.title"));
  await act(async () => settings?.click());
  expect(openSettings).toHaveBeenCalledTimes(1);
  await act(async () => button(t("recent.archived")).click());
  expect(container.querySelectorAll("[data-project-archive] li")).toHaveLength(50);
  await act(async () => button(t("text_activity.show_more")).click());
  await act(async () => button("Private conversation 50").click());
  expect(open.mock.calls).toEqual([["row-50"]]);
  await mount(view);
  const seen: object[] = [];
  const report = await edit({
    info: { settings: { label: "Options" } },
    history: { archive: {
      label: "Past chats", more: { label: "Next page" },
      restore: { label: "Bring back", after: [{ id: "badge", render: props => { seen.push(props); return null; } }] },
    } },
  });
  expect(container.querySelector("h2 button")?.getAttribute("aria-label")).toBe("Options");
  await act(async () => button("Past chats").click());
  await act(async () => button("Next page").click());
  const last = container.querySelector<HTMLButtonElement>('[aria-label="Bring back: Private conversation 50"]');
  expect(last).toBeTruthy();
  await act(async () => last?.click());
  expect(restore.mock.calls).toEqual([["row-50"]]);
  expect(seen).toContainEqual({ label: "Bring back" });
  expect(JSON.stringify([seen, report])).not.toMatch(/Private conversation|row-50/);
  await edit({});
  expect(container.querySelectorAll("[data-project-archive] li")).toHaveLength(51);
  expect(last?.getAttribute("aria-label")).toBe(t("session_management.restore_session") + ": Private conversation 50");
  const limited = { ...project, openSettings: undefined, restore: undefined };
  await mount(<><ProjectInfo project={limited} /><ProjectChatList project={limited} /></>);
  expect(container.querySelector("h2 button")).toBeNull();
  expect(container.querySelector("[data-project-archive] li button + button")).toBeNull();
});

test("empty and folderless projects convey the current state independently of available chats", async () => {
  const project = { name: "Group", open: () => {}, chats: [] };
  await mount(<><ProjectInfo project={project} /><ProjectChatList project={project} /></>);
  await edit({
    info: { after: [{ id: "connection", render: ({ connected }) => connected ? "Connected" : "No folder" }] },
    history: { empty: { render: () => <small>Begin a conversation</small> } },
  });
  expect(container.textContent).toContain("No folder");
  expect(container.querySelector("small")?.textContent).toBe("Begin a conversation");
  await edit({});
  expect(container.textContent).toContain(t("projects.empty"));
  expect(container.querySelector("p")?.hasAttribute("title")).toBe(false);
});

test("project creation keeps the typed name, validates input, reports failed sync and opens only a confirmed group", async () => {
  const initial = useSessionManagementStore.getState();
  const close = mock(() => {});
  const open = mock((_id: string) => {});
  const submit = () => act(async () => {
    document.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  try {
    await mount(<ProjectDialog homeId="composition-home" onClose={close} openGroup={open} />);
    const field = input();
    await typeName(field, "   ");
    const help = mock(() => {});
    await edit({ create: { heading: { title: "New group" }, name: {
      label: "Group name", before: [{ id: "help", render: () => <button onClick={help}>Project help</button> }],
    }, submit: { label: "Add group" } } });
    expect(button("Add group").disabled).toBe(true);
    expect(field.maxLength).toBe(120);
    expect(field.required).toBe(true);
    await typeName(field, "  Draft  ");
    expect(button("Add group").disabled).toBe(false);
    await act(async () => button("Project help").click());
    expect(help).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(open).not.toHaveBeenCalled();
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(help).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Project unavailable");
    expect(open).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await edit({});
    expect(input()).toBe(field);
    expect(field.value).toBe("  Draft  ");
    const disconnected = async () => null;
    setSessionGroupSyncHandler({
      createGroup: async (_, group) => ({ groups: [group], assignments: {} }),
      assignGroup: disconnected, reorderGroups: disconnected, renameGroup: disconnected, removeGroup: disconnected,
    });
    await submit();
    const [created] = useSessionManagementStore.getState().groupsByWorkspace["composition-home"].groups;
    expect(created.label).toBe("Draft");
    expect(open.mock.calls).toEqual([[created.id]]);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    setSessionGroupSyncHandler(null);
    useSessionManagementStore.setState(initial, true);
  }
});

test("project, folder and classic group dialogs retain their destination and native save action", async () => {
  const save = mock((_name: string) => {});
  const show = (kind: "project" | "folder" | "group", name: string) =>
    mount(<Dialog open><DialogContent><GroupCreationContent kind={kind} name={name} onChange={() => {}} onSave={save} /></DialogContent></Dialog>);
  await show("project", "  ");
  const field = input();
  expect(field.placeholder).toBe(t("projects.name"));
  await edit({ group: { create: {
    name: { placeholder: "Group title", after: [{ id: "kind", render: ({ kind }) => <small>{kind}</small> }] },
    save: { label: "Add group" },
  } } });
  expect(button("Add group").disabled).toBe(true);
  expect(document.querySelector("small")?.textContent).toBe("project");
  await show("folder", "  Notes  ");
  expect(input()).toBe(field);
  expect(field.placeholder).toBe("Group title");
  expect(document.querySelector("small")?.textContent).toBe("folder");
  await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(save.mock.calls).toEqual([["Notes"]]);
  await edit({});
  expect(field.placeholder).toBe(t("chat_groups.name"));
  await show("group", "  Next  ");
  expect(field.placeholder).toBe(t("session_management.new_group_prompt"));
  await act(async () => button(t("common.save")).click());
  expect(save.mock.calls).toEqual([["Notes"], ["Next"]]);
});

test("workspace creation keeps the native capability gate, selection and submit payload after restoration", async () => {
  const pick = mock(async () => "/private/work");
  const confirm = mock((..._args: Parameters<Parameters<typeof CreateWorkspaceModal>[0]["onConfirm"]>) => {});
  const props = { open: true, onClose() {}, onConfirm: confirm, onPickFolder: pick };
  let invoke: (() => void) | undefined;
  const seen: object[] = [];
  await mount(<CreateWorkspaceModal {...props} localDisabled localDisabledReason="Desktop required" />);
  await edit({ workspace: { create: {
    local: { title: "Local files", after: [{ id: "extra", render: props => { invoke = props.invoke; return null; } }] },
    selectFolder: { label: "Browse", after: [{ id: "selection", render: props => { seen.push(props); return null; } }] },
    analytics: { title: "Organize", name: { placeholder: "Project title", after: [{ id: "watch", render: props => { seen.push(props); return null; } }] } },
    confirm: { label: "Use folder" },
  } } });
  expect(button("Local files").disabled).toBe(true);
  expect(button("Local files").textContent).toContain("Desktop required");
  await act(async () => invoke?.());
  expect(pick).not.toHaveBeenCalled();
  expect(button("Local files").disabled).toBe(true);
  await mount(<CreateWorkspaceModal {...props} />);
  await act(async () => button("Local files").click());
  expect(button("Use folder").disabled).toBe(true);
  await act(async () => {
    button("Browse").click();
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  expect(pick).toHaveBeenCalledTimes(1);
  expect(button("Use folder").disabled).toBe(false);
  await act(async () => button("Organize").click());
  const field = input();
  expect(field.placeholder).toBe("Project title");
  await typeName(field, "  Private project  ");
  expect(seen.some(props => "selected" in props && props.selected)).toBe(true);
  expect(JSON.stringify(seen)).not.toMatch(/private\/work|Private project/);
  await edit({});
  expect(input()).toBe(field);
  expect(field.placeholder).toBe("Billing API");
  expect(document.body.textContent).toContain("/private/work");
  await act(async () => button(t("dashboard.create_workspace_confirm")).click());
  expect(confirm.mock.calls).toEqual([["starter", "/private/work", { projectLabel: "Private project" }]]);
});

test("workspace setup exposes progress flags while preserving disabled actions and private diagnostics", async () => {
  const props = {
    open: true, onClose() {}, onConfirm() {}, onPickFolder: async () => null,
    workerDisabled: true, workerDisabledReason: "Private reason", workerDebugLines: ["Private debug"],
    workerRetryLabel: "Try again", onWorkerRetry() {}, onConfirmWorker() {},
  };
  const seen: object[] = [];
  const observer = { id: "observe", render: (props: object) => { seen.push(props); return null; } };
  await mount(<CreateWorkspaceModal {...props} />);
  await edit({ workspace: { create: {
    worker: { confirm: { label: "Sandbox" }, debug: { after: [observer] }, retry: { after: [observer] } },
    progress: { after: [observer], logs: { label: "Details" } },
  } } });
  await act(async () => button(t("dashboard.create_local_workspace_title")).click());
  expect(button("Sandbox").disabled).toBe(true);
  expect(document.body.textContent).toContain("Private reason");
  await mount(<CreateWorkspaceModal {...props} submitting submittingProgress={{
    runId: "private-run", startedAt: 0, stage: "Private stage", error: "Private error", steps: [], logs: ["Private log"],
  }} />);
  expect(button("Try again").disabled).toBe(true);
  expect(document.body.textContent).not.toContain("Private log");
  await act(async () => button("Details").click());
  expect(document.body.textContent).toContain("Private log");
  expect(seen).toContainEqual({ expanded: true, failed: true });
  expect(JSON.stringify(seen)).not.toMatch(/private/i);
  await edit({});
  expect(button("Hide logs")).toBeTruthy();
  expect(button("Try again").disabled).toBe(true);
});

test("workspace rename keeps the controlled input, keyboard guard and save policy during live edits", async () => {
  const save = mock(() => {});
  const props = { open: true, title: "Private workspace", onClose() {}, onTitleChange() {}, onSave: save };
  const key = (isComposing: boolean) => act(async () => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
  });
  await mount(<RenameWorkspaceModal {...props} busy canSave={false} />);
  const field = input();
  field.focus();
  await edit({ workspace: { rename: {
    name: { label: "Folder name", placeholder: "Enter a name" }, save: { label: "Apply" },
  } } });
  expect(document.activeElement).toBe(field);
  expect(field.placeholder).toBe("Enter a name");
  expect(field.value).toBe(props.title);
  expect(button("Apply").disabled).toBe(true);
  await key(false);
  expect(save).not.toHaveBeenCalled();
  await mount(<RenameWorkspaceModal {...props} busy={false} canSave />);
  await key(true);
  expect(save).not.toHaveBeenCalled();
  await edit({});
  expect(input()).toBe(field);
  expect(field.placeholder).toBe(t("workspace.rename_placeholder"));
  await key(false);
  expect(save).toHaveBeenCalledTimes(1);
});
