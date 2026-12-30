/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { compose, createPartHost, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { createRoot } = await import("react-dom/client");
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
mock.module("@/react-app/domains/cloud/desktop-config-provider", () => ({ ...desktopConfig, useCheckDesktopRestriction: () => () => false }));

const { t } = await import("../src/i18n");
const { SidebarProvider } = await import("../src/components/ui/sidebar");
const { OpenworkServerError, createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { SettingsSidebar } = await import("../src/react-app/domains/settings/shell/settings-page");
const { SettingsShell } = await import("../src/react-app/domains/settings/shell/settings-shell");
const { ProjectSettingsView } = await import("../src/react-app/domains/settings/pages/project-settings-view");
const { PreferencesView } = await import("../src/react-app/domains/settings/pages/preferences-view");
const { GeneralSettingsView } = await import("../src/react-app/domains/settings/pages/general-view");
const { useSettingsProject } = await import("../src/react-app/shell/use-settings-project");
const { projectSettingsPath, projectSettingsReturnRoute } = await import("../src/react-app/shell/workspace-routes");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");

const noop = () => {};
let root: Root;
let container: HTMLDivElement;
const groups = useSessionManagementStore.getState();

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useSessionManagementStore.setState(groups, true);
});
afterAll(async () => {
  mock.restore();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function render(children: ReactNode) {
  const queryClient = new QueryClient();
  await act(async () => root.render(
    <PlatformProvider value={createDefaultPlatform()}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </PlatformProvider>,
  ));
  await act(async () => { await Promise.resolve(); });
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

function field(element: HTMLInputElement | HTMLTextAreaElement | null, value: string) {
  if (!element) throw new Error("Missing field");
  const { prototype } = element instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
  return act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const button = (label: string) => [...container.querySelectorAll("button")].find((item) =>
  item.textContent?.trim() === label || item.getAttribute("aria-label") === label);

const workspaces = [{ id: "atlas", name: "Atlas", color: "#123456" }, { id: "beacon", name: "Beacon", color: "#654321" }];
const shell = {
  onSelectTab: noop, developerMode: false, selectedWorkspaceId: "atlas", selectedWorkspaceName: "Atlas",
  selectedWorkspaceColor: "#123456", workspaces, onSelectWorkspace: noop, onClose: noop,
};
const sidebar = (props: Pick<ComponentProps<typeof SettingsSidebar>, "activeTab" | "projectName">) =>
  render(<SidebarProvider><SettingsSidebar {...shell} {...props} /></SidebarProvider>);
const navigation = () => ({
  groups: [...container.querySelectorAll("[data-sidebar=group-label]")].map((item) => item.textContent),
  tabs: [...container.querySelectorAll("[data-sidebar=content] button")].map((item) => item.textContent),
});

test("Classic settings keep the workspace picker and its two groups", async () => {
  await sidebar({ activeTab: "preferences" });
  expect(container.querySelector("[aria-haspopup=menu]")?.textContent).toContain("Atlas");
  expect(navigation().groups.slice(0, 2)).toEqual([t("settings.group_workspace"), t("settings.group_global")]);
  expect(navigation().tabs).not.toContain(t("project_settings.title"));
});

test("Projects has app settings with no picker, and shows a project's tabs only in that project", async () => {
  await sidebar({ activeTab: "preferences", projectName: "Atlas" });
  expect(container.querySelector("[aria-haspopup=menu]")).toBeNull();
  expect(container.textContent).not.toContain("Atlas");
  expect(navigation().groups[0]).toBe(t("project_settings.app"));
  expect(navigation().tabs.slice(1, 4)).toEqual(["Preferences", "Permissions", "Advanced"]);

  await sidebar({ activeTab: "project", projectName: "Atlas" });
  expect(container.querySelector("[aria-haspopup=menu]")).toBeNull();
  expect(navigation().groups.slice(0, 2)).toEqual(["Atlas", t("project_settings.app")]);
  expect(navigation().tabs.slice(1, 4)).toEqual([t("project_settings.title"), "Library", "Import"]);
});

test("settings beside a chat have no picker in Projects either", async () => {
  const pane = (projectName?: string) => render(
    <SettingsShell {...shell} compact activeTab="extensions" projectName={projectName} headerStatus="connected" busyHint={null}>{null}</SettingsShell>);
  await pane();
  expect(container.querySelectorAll("header [aria-haspopup=menu]").length).toBe(2);
  await pane("Atlas");
  expect(container.querySelectorAll("header [aria-haspopup=menu]").length).toBe(1);
});

test("settings shared by every project say so, and Classic wording stays", async () => {
  const preferences = (scope?: string) => render(<PreferencesView scope={scope} busy={false} showThinking onToggleShowThinking={noop} autoCompactContext
    autoCompactContextBusy={false} onToggleAutoCompactContext={noop} analyticsEnabled onToggleAnalytics={noop} followUpDefault="queue" onFollowUpDefaultChange={noop}
    keepAwake onToggleKeepAwake={noop} desktopNotifications="all" onDesktopNotificationsChange={noop} linkOpenDestination="openwork" onLinkOpenDestinationChange={noop} />);
  await preferences(t("project_settings.scope"));
  expect(container.textContent).toContain("Applies to all projects");
  expect(container.textContent).not.toContain("workspace");
  await preferences();
  expect(container.textContent).toContain(t("settings.auto_compact_desc"));
  expect(container.textContent).not.toContain("Applies to all projects");
});

test("the settings overview offers OpenWork Chat's settings instead of a workspace group", async () => {
  const openChats = mock(noop);
  const overview = (projects: boolean) => render(<GeneralSettingsView projects={projects} onOpenChatSettings={projects ? openChats : undefined}
    onNavigateTab={noop} developerMode={false} onSendFeedback={noop} onReportIssue={noop} />);
  await overview(true);
  expect(container.textContent).not.toMatch(/workspace|default model/i);
  const card = [...container.querySelectorAll("button")].find((item) => item.textContent?.includes("OpenWork Chat"));
  await act(async () => card?.click());
  expect(openChats).toHaveBeenCalledTimes(1);
  await overview(false);
  expect(container.textContent).toContain("Workspace");
  expect(container.textContent).not.toContain("OpenWork Chat");
});

const home = { id: "home", displayNameResolved: "OpenWork Chat" };
const atlas = { id: "atlas", displayNameResolved: "Atlas" };
const layout = { active: true, homeId: "home" };
const baseClient = createOpenworkServerClient({ baseUrl: "http://localhost:9" });
const endpoint = (client: typeof baseClient, workspaceId: string) => ({
  baseUrl: "http://localhost:9", token: "", workspaceId, client, mountedBaseUrl: "", opencodeBaseUrl: "",
});

async function settingsProject(input: Omit<Parameters<typeof useSettingsProject>[0], "projects" | "workspacesListed"> & { active?: boolean }) {
  const seen: { project?: ReturnType<typeof useSettingsProject> } = {};
  function Probe() {
    seen.project = useSettingsProject({ ...input, workspacesListed: true, projects: { ...layout, active: input.active ?? true } });
    return null;
  }
  await render(<Probe />);
  await settle();
  return seen;
}

test("each project has its own settings, and a project without a folder uses OpenWork Chat's", async () => {
  useSessionManagementStore.getState().replaceWorkspaceGroups("home", { groups: [{ id: "launch", label: "Launch" }], assignments: { chat: "launch" } });
  const client = endpoint(baseClient, "home");
  expect((await settingsProject({ workspace: atlas, endpoint: client })).project).toMatchObject({ name: "Atlas", sharing: null, status: "ready" });
  expect((await settingsProject({ workspace: home, endpoint: client, groupId: "launch" })).project).toMatchObject({ name: "Launch", sharing: "project" });
  expect((await settingsProject({ workspace: home, endpoint: client, sessionId: "chat" })).project).toMatchObject({ name: "Launch", groupId: "launch" });
  expect((await settingsProject({ workspace: home, endpoint: client, sessionId: "chat", groupId: null })).project).toMatchObject({ name: "OpenWork Chat", sharing: "chats" });
  expect((await settingsProject({ workspace: atlas, endpoint: client, active: false })).project).toBeNull();
});

test("a project without a folder is looked up when it isn't known yet, renamed in place, and reported when it's gone", async () => {
  const saved = { groups: [{ id: "launch", label: "Launch" }], assignments: {} };
  const renameSessionGroup = mock(async (_workspaceId: string, id: string, label: string) => ({ state: { groups: [{ id, label }], assignments: {} }, updatedAt: 2 }));
  const client = endpoint({ ...baseClient, getSessionGroups: async () => ({ state: saved, updatedAt: 1 }), renameSessionGroup }, "home");
  const seen = await settingsProject({ workspace: home, endpoint: client, groupId: "launch" });
  expect(seen.project).toMatchObject({ name: "Launch", status: "ready" });
  await act(async () => seen.project?.renameGroup("Liftoff"));
  expect(renameSessionGroup).toHaveBeenCalledWith("home", "launch", "Liftoff");
  expect(seen.project?.name).toBe("Liftoff");
  expect((await settingsProject({ workspace: home, endpoint: client, groupId: "gone" })).project).toMatchObject({ name: t("projects.unavailable"), status: "missing" });
});

function projectClient(files: Record<string, { content: string; updatedAt: number }>) {
  const writes: unknown[] = [];
  const client: typeof baseClient = {
    ...baseClient,
    readWorkspaceFile: async (_workspaceId, path) => {
      const file = files[path];
      if (!file) throw new OpenworkServerError(404, "file_not_found", "File not found");
      return { path, bytes: file.content.length, ...file };
    },
    statWorkspaceFile: async (_workspaceId, path) => ({ ok: true, path, exists: Boolean(files[path]) }),
    writeWorkspaceFile: async (_workspaceId, payload) => {
      writes.push(payload);
      if (files[payload.path] && files[payload.path].updatedAt !== payload.baseUpdatedAt) throw new OpenworkServerError(409, "conflict", "File changed since it was loaded");
      files[payload.path] = { content: payload.content, updatedAt: 9 };
      return { ok: true, path: payload.path, bytes: payload.content.length, updatedAt: 9 };
    },
    listSkills: async () => ({ items: [
      { name: "release-notes", path: "", description: "", scope: "project" },
      { name: "everywhere", path: "", description: "", scope: "global" },
    ] }),
    listMcp: async () => ({ items: [
      { name: "tracker", config: {}, source: "config.project" },
      { name: "shared", config: {}, source: "config.global" },
      { name: "openwork-cloud", config: {}, source: "config.remote" },
    ] }),
  };
  return { client, writes };
}

const projectView = (props: Partial<ComponentProps<typeof ProjectSettingsView>>) => (
  <ProjectSettingsView name="Atlas" folder="/work/atlas" sharing={null} client={null} workspaceId="atlas" modelLabel="Example Model"
    onRename={async () => {}} onChangeModel={noop} onOpenSkills={noop} onOpenConnections={noop} {...props} />
);

test("a folder project shows its name, folder, instructions, model, and only its own skills and connections", async () => {
  const { client } = projectClient({ "AGENTS.md": { content: "Use metric units.", updatedAt: 3 } });
  const rename = mock(async (_name: string) => {});
  await render(projectView({ client, onRename: rename }));
  await settle();
  const name = container.querySelector("input");
  expect(name?.value).toBe("Atlas");
  expect(container.textContent).toContain("/work/atlas");
  expect(container.querySelector("textarea")?.value).toBe("Use metric units.");
  expect(button("Default model: Example Model")).toBeDefined();
  expect(container.textContent).toContain("release-notes");
  expect(container.textContent).toContain("tracker");
  expect(container.textContent).not.toMatch(/everywhere|shared|openwork-cloud/);
  await field(name, "Atlas North");
  await act(async () => { name?.focus(); name?.blur(); });
  await settle();
  expect(rename).toHaveBeenCalledWith("Atlas North", expect.anything());
});

function settingsPlan(settings: NonNullable<UI["settings"]>) {
  const app: ClientApp = {
    id: "review", name: "Review", version: "1",
    sources: [{ id: "help", name: "Help", version: "1", digest: "test", entry: "client.tsx",
      files: [], permissions: [], features: {}, exports: { settings } }],
  };
  return compose(app, { app, workspaceId: "test", recording: false });
}

test("project presentation restores in place without publishing names, paths, instructions or destinations", async () => {
  const { client, writes } = projectClient({ "AGENTS.md": { content: "Private guidance", updatedAt: 3 } });
  const host = createPartHost();
  const openSkills = mock(noop);
  const seen: object[] = [];
  const capture = { after: [{ id: "help", render: (props: object) => { seen.push(props); return null; } }] };
  const { parts, report } = settingsPlan({ project: {
    name: capture, model: capture, row: { heading: capture },
    instructions: { editor: { placeholder: "Team guidance", ...capture }, save: capture },
    manage: { label: "Browse", action: ({ invoke }) => { invoke(); invoke(); }, ...capture },
  } });
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await render(<PublicParts environment={{ host }}>{projectView({ client, onOpenSkills: openSkills })}</PublicParts>);
  await settle();
  const area = container.querySelector("textarea");
  await field(area, "Unsaved instructions");
  area?.focus();
  await act(async () => host.commit(parts));
  expect(area?.placeholder).toBe("Team guidance");
  expect(document.activeElement).toBe(area);
  expect(seen).toContainEqual({ disabled: false });
  expect(JSON.stringify(seen)).not.toMatch(/atlas|private guidance|unsaved instructions|example model|release-notes|tracker/i);
  await act(async () => button(`Browse: ${t("settings.tab_skills")}`)?.click());
  expect(openSkills).toHaveBeenCalledTimes(1);
  await act(async () => host.commit(new Map()));
  expect(container.querySelector("textarea")).toBe(area);
  expect(area?.placeholder).toBe(t("project_settings.instructions_placeholder"));
  expect(area?.value).toBe("Unsaved instructions");
  expect(writes).toHaveLength(0);
});

test("project writes, sandbox setup and connector grants reject replacement", () => {
  for (const path of [
    "project.name", "project.instructions.save", "project.instructions.editor", "project.instructions.reload",
    "project.model", "permissions.sandbox.support.turnOn", "permissions.sandbox.connectors.switch",
  ]) {
    const settings = path.split(".").reduceRight<object>((child, key) => ({ [key]: child }), { render: () => null });
    const { report, parts } = settingsPlan(settings);
    expect(report.features[0]?.error).toBeTruthy();
    expect(parts.size).toBe(0);
  }
});

test("a project without a folder has its own instructions, and says what it shares with OpenWork Chat", async () => {
  const { client, writes } = projectClient({ "AGENTS.md": { content: "Shared by all chats", updatedAt: 1 } });
  const saved: Record<string, { content: string; updatedAt: number }> = { research: { content: "Cite sources.", updatedAt: 4 } };
  const withInstructions: typeof baseClient = {
    ...client,
    getProjectInstructions: async (_workspaceId, groupId) => saved[groupId] ?? { content: "", updatedAt: null },
    saveProjectInstructions: async (_workspaceId, groupId, { content, baseUpdatedAt }) => {
      if ((saved[groupId]?.updatedAt ?? null) !== baseUpdatedAt) throw new OpenworkServerError(409, "conflict", "Changed");
      return saved[groupId] = { content, updatedAt: (baseUpdatedAt ?? 0) + 1 };
    },
  };
  const area = () => container.querySelector("textarea");
  const show = async (groupId: string) => {
    await render(projectView({ client: withInstructions, name: groupId, folder: undefined, sharing: "project", groupId }));
    await settle();
  };
  await show("launch");
  expect(area()?.value).toBe("");
  expect(container.textContent).toContain(t("project_settings.shared_project"));
  expect(container.textContent).not.toMatch(/AGENTS\.md|\/work\/atlas/);
  await field(area(), "Write in French.");
  await act(async () => button("Save")?.click());
  await settle();
  expect(saved.launch).toEqual({ content: "Write in French.", updatedAt: 1 });
  expect(writes).toEqual([]);

  await show("research");
  expect(area()?.value).toBe("Cite sources.");
  saved.research = { content: "Edited elsewhere", updatedAt: 9 };
  await field(area(), "Mine");
  await act(async () => button("Save")?.click());
  await settle();
  expect(saved.research.content).toBe("Edited elsewhere");
  expect(container.textContent).toContain(t("project_settings.instructions_conflict"));
  expect(area()?.value).toBe("Mine");
});

test("OpenWork Chat's page edits the instructions that every chat without a folder shares", async () => {
  const { client } = projectClient({ "AGENTS.md": { content: "Shared by all chats", updatedAt: 1 } });
  await render(projectView({ client, name: "OpenWork Chat", folder: undefined, sharing: "chats", onRename: undefined }));
  await settle();
  expect(container.querySelector("input")).toBeNull();
  expect(container.querySelector("textarea")?.value).toBe("Shared by all chats");
  expect(container.textContent).toContain(t("project_settings.shared_chats"));
});

test("instructions save to AGENTS.md and never overwrite a newer copy", async () => {
  const files = { "AGENTS.md": { content: "First", updatedAt: 3 } };
  const { client, writes } = projectClient(files);
  await render(projectView({ client }));
  await settle();
  const area = () => container.querySelector("textarea");
  await field(area(), "Second");
  await act(async () => button("Save")?.click());
  await settle();
  expect(writes).toEqual([{ path: "AGENTS.md", content: "Second", baseUpdatedAt: 3, fileScope: "workspace" }]);
  expect(area()?.value).toBe("Second");

  await field(area(), "Third");
  files["AGENTS.md"] = { content: "Edited elsewhere", updatedAt: 12 };
  await act(async () => button("Save")?.click());
  await settle();
  expect(files["AGENTS.md"].content).toBe("Edited elsewhere");
  expect(container.textContent).toContain(t("project_settings.instructions_conflict"));
  expect(area()?.value).toBe("Third");
  await act(async () => button(t("project_settings.load_latest"))?.click());
  await settle();
  expect(area()?.value).toBe("Edited elsewhere");
});

test("a folder with only CLAUDE.md is warned before new instructions take over", async () => {
  const files: Parameters<typeof projectClient>[0] = { "CLAUDE.md": { content: "Existing", updatedAt: 1 } };
  const { client, writes } = projectClient(files);
  await render(projectView({ client }));
  await settle();
  expect(container.textContent).toContain(t("project_settings.claude_md"));
  await field(container.querySelector("textarea"), "New");
  files["AGENTS.md"] = { content: "Created elsewhere", updatedAt: 5 };
  await act(async () => button("Save")?.click());
  await settle();
  expect(writes).toEqual([]);
  expect(container.textContent).toContain(t("project_settings.instructions_conflict"));
});

test("project settings links keep the project and lead back to where the person was", () => {
  expect(projectSettingsPath()).toBe("project");
  expect(projectSettingsPath("grp 1/2")).toBe("project/grp%201%2F2");
  expect(projectSettingsReturnRoute("beacon", "atlas", "chat")).toBe("/workspace/atlas/session/chat");
  expect(projectSettingsReturnRoute("home", "home", null, "grp 1")).toBe("/workspace/home/session?draftGroup=grp%201");
  expect(projectSettingsReturnRoute("beacon", null, null)).toBe("/workspace/beacon/session");
});
