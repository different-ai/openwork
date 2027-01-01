import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { compose, createPartHost, PublicParts, type ClientApp, type Decisions, type UI } from "@openwork/ui/modules";
import { t } from "@/i18n";
import type { UpdatesViewProps } from "../src/react-app/domains/settings/pages/updates-view";

const ownedDom = !GlobalRegistrator.isRegistered;
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { GeneralSettingsView } = await import("../src/react-app/domains/settings/pages/general-view");
const { PreferencesView } = await import("../src/react-app/domains/settings/pages/preferences-view");
const { ChatModelContext } = await import("../src/react-app/kernel/chat-model-context");
const { AppearanceView } = await import("../src/react-app/domains/settings/pages/appearance-view");
const { UpdatesView } = await import("../src/react-app/domains/settings/pages/updates-view");

type Settings = NonNullable<UI["settings"]>;
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  environment = { host: createPartHost() };
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});

afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister();
});

function resolve(settings: Settings, decisions?: Partial<Decisions>) {
  const app: ClientApp = {
    id: "test", version: "1", name: "Test",
    sources: [{ id: "reviewed", name: "Reviewed", version: "1", entry: "client.tsx",
      digest: "test", files: [], permissions: [], features: {}, exports: { settings } }],
  };
  return compose(app, { app, workspaceId: "test", recording: false }, decisions);
}

async function edit(settings: Settings, decisions?: Partial<Decisions>) {
  const { report, parts } = resolve(settings, decisions);
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(parts));
  return report;
}

async function mount(view: ReactNode) {
  await act(async () => root.render(<PublicParts environment={environment}>{view}</PublicParts>));
}

function control(selector: string) {
  const node = container.querySelector<HTMLElement>(selector);
  if (!node) throw new Error("Missing control " + selector);
  return node;
}

test("General can rearrange sections and change one repeated child while retaining native navigation", async () => {
  const navigate = mock(() => {});
  const feedback = mock(() => {});
  await mount(<GeneralSettingsView developerMode={false} onNavigateTab={navigate} onSendFeedback={feedback} onReportIssue={() => {}} />);
  const original = container.innerHTML;
  await edit({ general: {
    render: ({ slots }) => <main>{slots.global}{slots.workspace}{slots.help}</main>,
    workspace: { label: "Current workspace" },
    card: {
      description: { render: ({ tab, scope, native }) => tab === "preferences" && scope === "workspace"
        ? <span data-test="selected">Review defaults</span> : native },
      action: ({ invoke }) => { invoke(); invoke(); },
    },
    help: { feedback: { label: "Feedback", icon: () => <i data-test="feedback" /> } },
  } });
  expect(control("main").textContent?.startsWith("Global")).toBe(true);
  expect(container.textContent).toContain("Current workspace");
  expect(container.querySelectorAll("[data-test=selected]")).toHaveLength(1);
  expect(container.textContent).toContain("Authorized folders and file access.");
  await act(async () => control("[data-test=selected]").closest("button")?.click());
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledWith("preferences");
  await act(async () => control("[data-test=feedback]").closest("button")?.click());
  expect(feedback).toHaveBeenCalledTimes(1);
  await edit({});
  expect(container.innerHTML).toBe(original);
});

test("preference edits keep focused switches, host guards, accessible names and opt-in state intact", async () => {
  const reasoning = mock(() => {});
  const compaction = mock(() => {});
  const analytics = mock(() => {});
  await mount(<PreferencesView
    busy={false} showThinking onToggleShowThinking={reasoning}
    autoCompactContext autoCompactContextBusy onToggleAutoCompactContext={compaction}
    analyticsEnabled={false} onToggleAnalytics={analytics} followUpDefault="queue" onFollowUpDefaultChange={() => {}}
    keepAwake={false} onToggleKeepAwake={() => {}} desktopNotifications="important" onDesktopNotificationsChange={() => {}}
    linkOpenDestination="openwork" onLinkOpenDestinationChange={() => {}}
  />);
  const first = control('[role="switch"]');
  const original = first.getAttribute("aria-label");
  first.focus();
  const change: Settings = { general: { preferences: {
    model: {
      reasoning: { label: "Show steps", after: [{ id: "hint", render: () => <small>Extra details</small> }] },
      compaction: { label: "Condense context" },
    },
    notifications: { mode: { label: "Alerts" } },
    privacy: { analytics: { after: [{ id: "privacy", render: props => <span data-test="privacy">{Object.keys(props).join()}</span> }] } },
  } } };
  const report = await edit(change);
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-label")).toBe("Show steps");
  expect(control("[data-slot=item-title]").textContent).toBe("Show steps");
  expect(control('[aria-label="Alerts"]').getAttribute("role")).toBe("combobox");
  expect(control("[data-test=privacy]").textContent).toBe("disabled");
  const hint = report.items.find(item => item.target === "settings.general.preferences.model.reasoning");
  if (!hint) throw new Error("Missing hint decision");
  expect(container.textContent).toContain("Extra details");
  await edit(change, { disabled: [hint.id] });
  expect(container.textContent).not.toContain("Extra details");
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-label")).toBe("Show steps");
  const locked = control('[aria-label="Condense context"]');
  expect(locked.hasAttribute("data-disabled")).toBe(true);
  await act(async () => { locked.click(); first.click(); });
  expect(reasoning).toHaveBeenCalledTimes(1);
  expect(compaction).not.toHaveBeenCalled();
  expect(analytics).not.toHaveBeenCalled();
  await edit({});
  expect(control('[role="switch"]')).toBe(first);
  expect(first.getAttribute("aria-label")).toBe(original);
});

test("a missing or rejected personal model stays visible and can be cleared without choosing a broken replacement", async () => {
  const save = mock(async () => true);
  const personal = { providerID: "ipr_example", modelID: "gwm_example" };
  const rejected = { ...personal, title: "Team model", description: "Example provider", problem: "Key rejected",
    behaviorTitle: "", behaviorLabel: "", behaviorValue: null, behaviorDescription: "", isFree: false };
  const noop = () => {};
  const show = (available: boolean, locked: boolean) => mount(
    <ChatModelContext.Provider value={{ save, personal, pending: false, locked, localOnly: false }}>
      <PreferencesView modelOptions={available ? [rejected] : []} busy={false} showThinking onToggleShowThinking={noop}
        autoCompactContext autoCompactContextBusy={false} onToggleAutoCompactContext={noop} analyticsEnabled={false} onToggleAnalytics={noop}
        followUpDefault="queue" onFollowUpDefaultChange={noop} keepAwake={false} onToggleKeepAwake={noop}
        desktopNotifications="important" onDesktopNotificationsChange={noop} linkOpenDestination="openwork" onLinkOpenDestinationChange={noop} />
    </ChatModelContext.Provider>,
  );
  const picker = () => control('[aria-label="Default model"]');
  await show(false, false);
  expect(picker().textContent).toContain("Saved model unavailable");
  expect(container.textContent).toContain("New chats use the next available default");
  expect(picker().hasAttribute("data-disabled")).toBe(false);
  await show(true, true);
  expect(picker().textContent).toContain("Key rejected");
  expect(picker().hasAttribute("data-disabled")).toBe(true);
  expect(container.textContent).toContain("Everyone’s starting model is locked");
  await show(true, false);
  await act(async () => picker().click());
  const choices = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const warned = choices.find(item => item.textContent?.includes("Key rejected"));
  expect(warned?.getAttribute("aria-disabled")).toBe("true");
  const choose = async (item?: HTMLElement) => {
    if (!item) throw new Error("Missing default model option");
    await act(async () => item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
    await act(async () => item.click());
  };
  await choose(warned);
  expect(save).not.toHaveBeenCalled();
  await choose(choices.find(item => item.textContent === "Use my team’s default"));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(null);
});

test("Appearance keeps the native language picker and gallery while respecting project availability", async () => {
  const switchLayout = mock(async () => {});
  const theme = mock(() => {});
  const appearance = (available: boolean, busy = false) => <AppearanceView busy={false}
    projects={{ available, busy, active: false, switchLayout }}
    themeMode="light" setThemeMode={theme} language="fr" setLanguage={() => {}}
    hideTitlebar={false} toggleHideTitlebar={() => {}} />;
  await mount(appearance(false));
  const picker = control('[role="combobox"]');
  picker.focus();
  await edit({ appearance: {
    language: { label: "Interface language", description: { label: "Applies to menus" } },
    projects: { switchLayout: { label: "Use projects" } },
    theme: { preview: { render: ({ mode, native }) => mode === "dark" ? <span data-test="dark" /> : native } },
  } });
  expect(document.activeElement).toBe(picker);
  expect(picker.getAttribute("aria-label")).toBe("Interface language");
  expect(picker.textContent).toContain("French");
  expect(container.textContent).toContain("Applies to menus");
  expect(container.textContent).not.toContain("Use projects");
  expect(container.querySelectorAll("[data-slot=toggle-group-item]")).toHaveLength(3);
  await act(async () => control("[data-test=dark]").closest("button")?.click());
  expect(theme).toHaveBeenCalledWith("dark");
  await mount(appearance(true, true));
  const project = Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Use projects");
  if (!project) throw new Error("Missing project switch");
  await act(async () => project.click());
  expect(switchLayout).not.toHaveBeenCalled();
  await mount(appearance(true));
  await act(async () => project.click());
  expect(switchLayout).toHaveBeenCalledWith(true);
  await edit({});
  expect(control('[role="combobox"]')).toBe(picker);
  expect(picker.getAttribute("aria-label")).toBe(t("settings.language"));
  expect(container.querySelector("[data-test=dark]")).toBeNull();
});

function updateView(overrides: Partial<UpdatesViewProps>) {
  return <UpdatesView busy={false} webDeployment={false} appVersion="1.0" updateEnv={{ supported: true }}
    updateAutoCheck toggleUpdateAutoCheck={() => {}} updateAutoDownload={false} toggleUpdateAutoDownload={() => {}}
    updateStatus={{ state: "ready", version: "1.1" }} anyActiveRuns={false} checkForUpdates={() => {}}
    downloadUpdate={() => {}} installUpdateAndRestart={() => {}} {...overrides} />;
}

test("update controls are unavailable under pending or managed policy, and disabled on web", async () => {
  const check = mock(() => {});
  await mount(updateView({ updateEnv: { pending: true }, checkForUpdates: check }));
  await edit({ updates: {
    check: { label: "Find release" },
    policy: { after: [{ id: "help", render: ({ pending }) => <small>{pending ? "Pending review" : "Ask IT"}</small> }] },
    channel: { after: [{ id: "extra", render: () => <span>Channel available</span> }] },
  } });
  expect(container.textContent).toContain("Pending review");
  expect(container.querySelector("[data-testid=updates-actions]")).toBeNull();
  await mount(updateView({ updateEnv: { managed: true, policySource: "device" }, checkForUpdates: check }));
  expect(control("[data-testid=updates-managed]").textContent).toContain("device policy");
  expect(container.textContent).toContain("Ask IT");
  expect(container.textContent).not.toContain("Find release");
  expect(container.textContent).not.toContain("Channel available");
  expect(environment.host.count("settings.updates.check")).toBe(0);
  await mount(updateView({ webDeployment: true, checkForUpdates: check }));
  const button = control("[data-testid=updates-actions] button");
  expect(button.textContent).toBe("Find release");
  await act(async () => button.click());
  expect(check).not.toHaveBeenCalled();
  expect(container.querySelector('[role="switch"]')).toBeNull();
});

test("status additions do not get error messages or install actions, and restore preserves restart confirmation", async () => {
  const install = mock(() => {});
  const status = { state: "ready", version: "1.1", checkError: "Host-only diagnostic" } as const;
  await mount(updateView({ updateStatus: status, anyActiveRuns: true, installUpdateAndRestart: install }));
  await edit({ updates: {
    status: { after: [{ id: "phase", render: props => <small data-test="phase">{JSON.stringify(props)}</small> }] },
    notice: { after: [{ id: "notice", render: props => <small data-test="notice">{JSON.stringify(props)}</small> }] },
    install: { after: [{ id: "install", render: props => <small data-test="install">{Object.keys(props).join()}</small> }] },
  } });
  expect(container.textContent).toContain("Host-only diagnostic");
  expect(control("[data-test=phase]").textContent).toBe('{"state":"ready","checking":false}');
  expect(control("[data-test=install]").textContent).toBe("disabled");
  expect(Array.from(container.querySelectorAll("[data-test=notice]"), el => el.textContent)).toEqual(['{"kind":"check"}', '{"kind":"restart"}']);
  const button = control("[data-testid=updates-actions] button:last-of-type");
  await act(async () => button.click());
  expect(install).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]');
  expect(dialog?.textContent).toContain("v1.1");
  await edit({});
  expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBe(dialog);
  expect(container.querySelector("[data-test=phase]")).toBeNull();
  const confirm = Array.from(dialog?.querySelectorAll("button") ?? []).find(node => node.textContent === button.textContent);
  await act(async () => confirm?.click());
  expect(install).toHaveBeenCalledTimes(1);
});

test("the composition resolver rejects ownership of protected update, consent and picker controls", () => {
  for (const path of [
    ["updates", "install"], ["updates", "policy"], ["general", "preferences", "privacy", "analytics"], ["appearance", "language"],
  ]) {
    const settings = path.reduceRight<Settings>((nested, key) => ({ [key]: nested }), Object.fromEntries([["render", () => null]]));
    const result = resolve(settings);
    expect(result.report.features.some(feature => Boolean(feature.error))).toBe(true);
    expect(result.parts.size).toBe(0);
  }
});

test("desktop-only window settings follow the runtime and keep the platform visibility guard", async () => {
  const toggle = mock(() => {});
  const previous = Reflect.get(window, "__OPENWORK_ELECTRON__");
  const view = (busy: boolean) => <AppearanceView busy={busy} themeMode="system" setThemeMode={() => {}}
    language="en" setLanguage={() => {}} hideTitlebar={false} toggleHideTitlebar={toggle} />;
  try {
    Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
    await mount(view(false));
    await edit({ appearance: { window: {
      hideTitlebar: { label: "Hide window title" }, menuBar: { label: "Native menus" },
    } } });
    expect(container.textContent).not.toContain("Hide window title");
    Reflect.set(window, "__OPENWORK_ELECTRON__", {});
    await mount(view(true));
    const button = control('[aria-label="Hide window title"]');
    expect(control('[aria-label="Native menus"]').closest(".hidden")?.classList.contains("windows:flex")).toBe(true);
    await act(async () => button.click());
    expect(toggle).not.toHaveBeenCalled();
    await mount(view(false));
    await act(async () => button.click());
    expect(toggle).toHaveBeenCalledTimes(1);
    await edit({});
    expect(button.getAttribute("aria-label")).toBe(t("settings.hide_titlebar"));
  } finally {
    if (previous === undefined) Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
    else Reflect.set(window, "__OPENWORK_ELECTRON__", previous);
  }
});

test("update progress additions receive only a bounded percentage while check and download stay disabled", async () => {
  await mount(updateView({ updateStatus: { state: "downloading", downloadedBytes: 37, totalBytes: 100 } }));
  await edit({ updates: {
    progress: { after: [{ id: "progress", render: props => <small data-test="progress">{JSON.stringify(props)}</small> }] },
    check: { label: "Check releases" }, autoDownload: { label: "Fetch new versions" },
  } });
  expect(control("[data-test=progress]").textContent).toBe('{"percent":37}');
  expect(control("[data-testid=updates-actions] button").textContent).toBe("Check releases");
  expect(container.querySelectorAll("[data-testid=updates-actions] button:disabled")).toHaveLength(3);
  expect(control('[aria-label="Fetch new versions"]').getAttribute("role")).toBe("switch");
  await mount(updateView({ updateStatus: { state: "downloading", downloadedBytes: 110, totalBytes: 100 } }));
  expect(control("[data-test=progress]").textContent).toBe('{"percent":100}');
  await mount(updateView({ updateStatus: { state: "available" } }));
  expect(container.querySelector("[data-test=progress]")).toBeNull();
  expect(control("[data-testid=updates-actions] button:nth-of-type(2)").hasAttribute("disabled")).toBe(false);
});
