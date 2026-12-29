import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { compose, createPartHost, partDefinitions, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";
import type { DebugViewProps } from "../src/react-app/domains/settings/pages/debug-view";

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { t } = await import("../src/i18n");
const { AdvancedDiagnosticsSection } = await import("../src/react-app/domains/settings/pages/advanced-diagnostics-section");
const { AdvancedDeveloperSection, AdvancedRuntimeConfigSourcesSection, AdvancedRuntimeSection } =
  await import("../src/react-app/domains/settings/pages/advanced-view-sections");
const { DebugView } = await import("../src/react-app/domains/settings/pages/debug-view");

type Diagnostics = NonNullable<NonNullable<UI["settings"]>["diagnostics"]>;
const oldAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let oldDesktop: PropertyDescriptor | undefined;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  oldDesktop = Object.getOwnPropertyDescriptor(window, "__OPENWORK_ELECTRON__");
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  environment = { host: createPartHost() };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  if (oldDesktop) Object.defineProperty(window, "__OPENWORK_ELECTRON__", oldDesktop);
  else Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", oldAct);
});
afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

async function mount(view: ReactNode) {
  await act(async () => root.render(<PublicParts environment={environment}>{view}</PublicParts>));
}

function resolve(diagnostics: Diagnostics, choose: Record<string, string> = {}) {
  const app: ClientApp = {
    id: "office", version: "1", name: "Office",
    sources: [{ id: "support", name: "Support", version: "1", entry: "client.tsx", digest: "test",
      permissions: [], files: [], features: {}, exports: { settings: { diagnostics } } }],
  };
  return compose(app, { app, workspaceId: "test", recording: false }, { choose });
}

async function edit(diagnostics: Diagnostics, choose: Record<string, string> = {}) {
  const { parts, report } = resolve(diagnostics, choose);
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(parts));
  return report;
}

function button(label: string) {
  const node = [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  if (!node) throw new Error("Missing button " + label);
  return node;
}

test("the support recheck is single-flight, revokes stale actions and rolls back separately from copy", async () => {
  const pending = Promise.withResolvers<null>();
  const refresh = mock(() => pending.promise);
  const copy = mock(async () => {});
  const view = (canCheck: boolean) => (
    <AdvancedDiagnosticsSection appVersion="private-version" controlPlaneUrl="https://private-host.invalid"
      signedIn={false} orgSelected={false} cloudMcpHealth={null} canCheck={canCheck} onRefresh={refresh} onCopyReport={copy} />
  );
  await mount(view(false));
  const original = container.textContent;
  expect(button("Check again").disabled).toBe(true);
  expect(original).toContain("Signed out");
  let check: (() => void) | undefined;
  const observed: object[] = [];
  const changes: Diagnostics = {
    support: {
      heading: { label: "Get support" },
      status: { after: [{ id: "help", render: props => { observed.push(props); return <i>{props.tone}</i>; } }] },
      check: {
        label: "Retry",
        action: ({ invoke }) => { invoke(); invoke(); },
        after: [{ id: "observe", render: props => { check = props.invoke; observed.push(props); return null; } }],
      },
      copy: {
        label: "Copy for support", icon: () => <i data-copy />,
        after: [{ id: "inspect", render: props => { observed.push(props); return null; } }],
      },
    },
  };
  const report = await edit(changes);
  expect(button("Retry").disabled).toBe(true);
  expect(button("Copy for support").querySelector("[data-copy]")).toBeTruthy();
  expect(typeof check).toBe("function");
  await act(async () => { check?.(); button("Retry").click(); button("Copy for support").click(); });
  expect(refresh).not.toHaveBeenCalled();
  expect(copy).toHaveBeenCalledTimes(1);
  await mount(view(true));
  const stale = check;
  await act(async () => { button("Retry").click(); check?.(); });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(button("Retry").disabled).toBe(true);
  await act(async () => { pending.resolve(null); });
  expect(button("Retry").disabled).toBe(false);
  const enabled = check;
  await mount(view(false));
  await act(async () => { stale?.(); enabled?.(); check?.(); });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(JSON.stringify({ report, observed })).not.toContain("private-");
  const decision = report.choices.find(item => item.target === "settings.diagnostics.support.heading.label");
  if (!decision) throw new Error("Missing heading");
  expect(container.querySelector("h3")?.textContent).toBe("Get support");
  await edit(changes, { [decision.target]: "openwork" });
  expect(container.querySelector("h3")?.textContent).toBe("Diagnostics");
  expect(button("Copy for support").title).toContain("Passwords and tokens are removed");
  await edit({});
  expect(container.textContent).toBe(original);
});

test("runtime headings can target one service and keep native statuses, restrictions and config data private", async () => {
  const refresh = mock(async () => {});
  const source = { path: "/private-path", keys: ["private-key"], exists: true, config: { default_agent: "private-agent" } };
  const view = (canInspect: boolean, busy = false) => (
    <>
      <AdvancedRuntimeSection clientTone="error" clientStatusLabel="Engine offline" clientDetailLines={["private-engine"]}
        openworkTone="ready" openworkStatusLabel="Server connected" openworkDetailLines={["private-server"]} />
      <AdvancedRuntimeConfigSourcesSection busy={busy} canInspect={canInspect} onRefresh={refresh}
        configStatusBusy={false} configStatusError={null} configStatus={!canInspect ? null : {
          runtime: source.config, effectiveRuntime: source.config, runtimeKeys: source.keys, managedFilePath: source.path,
          managedFileRebuiltAt: null, managedFileContentRedacted: null, userOpencode: source,
          sources: { projectOpencode: source, globalOpencode: source, runtimeDatabase: source, injected: source },
        }} />
    </>
  );
  await mount(view(false));
  const original = container.cloneNode(true);
  const observed: object[] = [];
  const observe = { id: "note", render: (props: object) => { observed.push(props); return null; } };
  await edit({
    runtime: { service: {
      heading: { render: ({ service, tone, native }) => service === "engine" && tone === "error" ? <strong>Local engine</strong> : native },
      status: { after: [observe] },
    } },
    config: {
      refresh: { label: "Reload config", after: [observe] },
      desiredJson: { label: "Requested settings", after: [observe] },
      sourceJson: { after: [observe] },
    },
  });
  expect(container.querySelectorAll("strong")).toHaveLength(1);
  expect(container.textContent).toContain(t("settings.openwork_server_label"));
  expect(container.textContent).toContain("Engine offline");
  expect(container.textContent).toContain("Server connected");
  expect(button("Reload config").disabled).toBe(true);
  await act(async () => button("Reload config").click());
  await mount(view(true, true));
  await act(async () => button("Reload config").click());
  expect(refresh).not.toHaveBeenCalled();
  await mount(view(true));
  expect(container.textContent).toContain("private-path");
  expect(container.querySelector("summary")?.textContent).toBe("Requested settings");
  expect(environment.host.count("settings.diagnostics.config.sourceJson")).toBe(4);
  expect(observed.filter(p => "source" in p).map(p => Reflect.get(p, "source"))).toContain("injected");
  expect(JSON.stringify(observed)).not.toContain("private-");
  expect(observed.some(p => "native" in p || "invoke" in p || "children" in p)).toBe(false);
  await act(async () => button("Reload config").click());
  expect(refresh).toHaveBeenCalledTimes(1);
  await mount(view(false));
  expect(environment.host.count("settings.diagnostics.config.sourceJson")).toBe(0);
  await edit({});
  expect(container.isEqualNode(original)).toBe(true);
});

test("developer controls keep their native accessibility, gated disclosure, private draft and submission", async () => {
  const toggleMode = mock(() => {});
  const toggle = mock(() => {});
  const submit = mock(async () => {});
  const view = (developerMode: boolean, busy = false) => (
    <AdvancedDeveloperSection busy={busy} developerMode={developerMode} opencodeDevModeEnabled deepLinkOpen
      deepLinkInput="openwork://private-draft" deepLinkBusy={false} deepLinkStatus="private-result"
      onToggleDeveloperMode={toggleMode} onToggleDeepLink={toggle} onSubmitDeepLink={submit} onDeepLinkInput={() => {}} />
  );
  await mount(view(true));
  expect(container.querySelector("textarea")).toBeNull();
  Reflect.set(window, "__OPENWORK_ELECTRON__", {});
  await mount(view(true));
  const field = container.querySelector("textarea");
  if (!field) throw new Error("Missing developer field");
  field.focus();
  field.setSelectionRange(3, 7);
  const observed: object[] = [];
  const observe = { id: "note", render: (props: object) => { observed.push(props); return null; } };
  let invokeToggle: (() => void) | undefined;
  await edit({ developer: {
    mode: { label: "Developer controls", after: [observe] },
    deepLink: {
      toggle: { label: "Show or hide", after: [{ id: "save", render: props => { invokeToggle = props.invoke; return null; } }] },
      field: { placeholder: "Paste a link", after: [observe] },
      open: { after: [observe] },
    },
  } });
  expect(field.placeholder).toBe("Paste a link");
  expect(field.value).toBe("openwork://private-draft");
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([3, 7]);
  expect(container.querySelector("h4")?.textContent).toBe("Developer controls");
  expect(container.querySelector('[role=switch]')?.getAttribute("aria-label")).toBe("Developer controls");
  expect(JSON.stringify(observed)).not.toContain("private-");
  expect(observed.some(p => "invoke" in p || "native" in p || "value" in p)).toBe(false);
  const stale = invokeToggle;
  await act(async () => button("Show or hide").click());
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  await mount(view(true, true));
  await act(async () => { stale?.(); invokeToggle?.(); button(t("settings.open_deeplink_action")).click(); });
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  await edit({});
  expect(container.querySelector("textarea")).toBe(field);
  expect(field.placeholder).toBe("openwork://...");
  await mount(view(false));
  expect(container.querySelector("textarea")).toBeNull();
  expect(environment.host.count("settings.diagnostics.developer.deepLink.toggle")).toBe(0);
});

function debugFixture(): DebugViewProps {
  const noop = () => {};
  const pill = { label: "private-status", className: "" };
  const card = { ...pill, lines: ["private-lines"], stdout: "private-stdout", stderr: "private-stderr" };
  return {
    developerMode: true, busy: false, anyActiveRuns: true, opencodeDevModeEnabled: true,
    agentContextDiagnostics: { scopeKey: { id: "private-scope" }, available: false, onRun: async () => { throw Error("Unavailable"); } },
    startupPreference: null, startupLabel: "private-startup", startupStatus: null,
    runtimeSummary: { appVersionLabel: "private-version", appCommitLabel: "", opencodeVersionLabel: "", openworkServerVersionLabel: "" },
    runtimeDebugReportJson: "private-report", bootstrapConfigDebugJson: "private-bootstrap", runtimeDebugStatus: null,
    runtimeConfigStatus: null, runtimeConfigStatusError: null, onCopyRuntimeDebugReport: noop, onExportRuntimeDebugReport: noop,
    developerLogRecordCount: 1, developerLogText: "private-log", developerLogStatus: null,
    onClearDeveloperLog: noop, onCopyDeveloperLog: noop, onExportDeveloperLog: noop,
    electronMigrationAvailable: false, electronMigrationUrl: "", electronMigrationSha256: "", electronMigrationSha512: "",
    electronMigrationArtifactLabel: null, electronMigrationBusy: false, electronMigrationStatus: null, electronPreviewReleaseUrl: "",
    onSetElectronMigrationUrl: noop, onSetElectronMigrationSha256: noop, onSetElectronMigrationSha512: noop,
    onOpenElectronPreviewRelease: noop, onResolveElectronAlphaArtifact: noop, onRevealElectronMigrationBackup: noop,
    onPrepareElectronMigrationSnapshot: noop, onInstallElectronPreviewFromTauri: noop, electronAlphaUpdaterAvailable: false,
    electronAlphaUpdaterBusy: false, electronAlphaUpdaterStatus: null, electronAlphaUpdaterChannel: "stable",
    onSetElectronAlphaUpdaterChannel: noop, onCheckElectronAlphaUpdates: noop, onStopHost: noop, onResetStartupPreference: noop,
    engineSource: "custom", engineCustomBinPath: "/private-bin", engineCustomBinPathLabel: "private-bin",
    onSetEngineSource: noop, onPickEngineBinary: noop, onClearEngineCustomBinPath: noop,
    onOpenResetModal: noop, resetModalBusy: false, resetStatus: null,
    opencodeRestarting: false, openworkServerRestarting: false, opencodeServiceStatus: null, openworkServiceStatus: null,
    opencodeLogStatus: null, openworkLogStatus: null, onCopyOpencodeLogs: noop, onExportOpencodeLogs: noop,
    onCopyOpenworkLogs: noop, onExportOpenworkLogs: noop, serviceRestartError: null, onRestartOpencode: noop,
    onRestartOpenworkServer: noop, engineCard: card, opencodeConnectCard: { ...card, metricsLines: [] }, openworkCard: card,
    openworkServerDiagnostics: null, runtimeWorkspaceId: "private-identifier", openworkServerCapabilities: null,
    pendingPermissions: ["private-pending"], events: ["private-event"], workspaceDebugEvents: ["private-events"],
    workspaceDebugEventsStatus: null, safeStringify: JSON.stringify, onClearWorkspaceDebugEvents: noop, openworkAuditEntries: [],
    openworkAuditStatus: pill, openworkAuditError: null, opencodeConnectStatus: null,
    nukeConfigBusy: true, nukeConfigStatus: null, nukePreviewBusy: false, nukeDialogOpen: false, nukeConfirmationText: "",
    nukeDeleteBootstrap: false, nukeManifestPreview: null, onOpenNukeDialog: noop, onCloseNukeDialog: noop,
    onSetNukeConfirmationText: noop, onSetNukeDeleteBootstrap: noop, onConfirmNukeOpenworkAndOpencodeConfig: noop,
  };
}

test("debug gates and log, restart, report and recovery operations stay native across a live edit", async () => {
  const props = debugFixture();
  const privileged = mock(() => {});
  const copy = mock(() => {});
  const run = mock(async () => { throw Error("private-error"); });
  const view = (developerMode: boolean, busy = false) => (
    <DebugView {...props} developerMode={developerMode} busy={busy}
      agentContextDiagnostics={{ ...props.agentContextDiagnostics, onRun: run }}
      onRestartOpencode={privileged} onRestartOpenworkServer={privileged} onOpenResetModal={privileged}
      onClearWorkspaceDebugEvents={privileged} onSetEngineSource={privileged} onOpenNukeDialog={privileged}
      onConfirmNukeOpenworkAndOpencodeConfig={privileged} onStopHost={privileged} onCopyDeveloperLog={copy} />
  );
  await mount(view(false));
  expect(container.textContent).toBe("");
  expect(environment.host.count("settings.diagnostics.debug.heading")).toBe(0);
  await mount(view(true));
  expect(button(t("settings.restart_opencode")).disabled).toBe(true);
  expect(button(t("settings.restart_openwork_server")).disabled).toBe(true);
  const reportDisclosure = container.querySelector("details");
  if (!reportDisclosure) throw new Error("Missing debug disclosure");
  reportDisclosure.open = true;
  const native = container.textContent;
  const observed: object[] = [];
  const observe = { id: "inspect", render: (props: object) => { observed.push(props); return null; } };
  const report = await edit({
    debug: {
      heading: { label: "Support report" },
      copy: { after: [observe] },
      reportJson: { label: "Report data", after: [observe] },
      service: {
        heading: { render: ({ service, native }) => service === "engine" ? <b>Execution</b> : native },
        restart: { icon: () => <i data-restart />, after: [observe] },
        output: { label: "Local output", after: [observe] },
        copyLogs: { after: [observe] }, exportLogs: { after: [observe] },
      },
      activity: { clear: { after: [observe] } },
      log: { copy: { icon: () => <i data-copy />, after: [observe] }, clear: { after: [observe] } },
      tools: { engineOption: { after: [observe] }, chooseBinary: { after: [observe] }, clearBinary: { after: [observe] } },
    },
    agent: { run: { label: "Verify locally", after: [observe] } },
  });
  expect(container.querySelector("details")).toBe(reportDisclosure);
  expect(reportDisclosure.open).toBe(true);
  expect(reportDisclosure.querySelector("summary")?.textContent).toBe("Report data");
  expect(reportDisclosure.textContent).toContain("private-report");
  expect(container.querySelectorAll("[data-restart]")).toHaveLength(2);
  expect(container.querySelectorAll("b")).toHaveLength(1);
  expect(button("Verify locally").disabled).toBe(true);
  await act(async () => {
    button("Verify locally").click();
    button(t("settings.restart_opencode")).click();
    container.querySelector("[data-copy]")?.closest("button")?.click();
  });
  expect(copy).toHaveBeenCalledTimes(1);
  expect(run).not.toHaveBeenCalled();
  Reflect.set(window, "__OPENWORK_ELECTRON__", {});
  await mount(view(true, true));
  expect(environment.host.count("settings.diagnostics.debug.tools.engineOption")).toBe(3);
  expect(button(t("settings.engine_custom_binary")).disabled).toBe(true);
  expect(button(t("settings.removing_local_state")).disabled).toBe(true);
  const reset = [...container.querySelectorAll("button")].filter(node => node.title === t("settings.stop_runs_to_reset"));
  expect(reset).toHaveLength(2);
  expect(reset.every(node => node.disabled)).toBe(true);
  await act(async () => {
    button(t("settings.engine_custom_binary")).click();
    button(t("settings.removing_local_state")).click();
    for (const node of reset) node.click();
  });
  expect(privileged).not.toHaveBeenCalled();
  expect(observed.length).toBeGreaterThan(10);
  expect(observed.some(p => "native" in p || "children" in p || "invoke" in p)).toBe(false);
  expect(JSON.stringify({ report, observed })).not.toContain("private-");
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  await mount(view(true));
  await edit({});
  expect(reportDisclosure.open).toBe(true);
  expect(container.textContent).toBe(native);
  await mount(view(false));
  expect(container.textContent).toBe("");
});

test("an untyped source cannot own private diagnostics, expose handlers or suppress privileged controls", () => {
  const override = mock(() => null);
  for (const edit of [{ action: override }, { render: override }, { wrap: override }, { visible: false }]) {
    const change = { order: 1, ...edit };
    for (const branch of [
      { support: { copy: change } },
      { support: { details: change } },
      { support: { healthJson: change } },
      { config: { refresh: change } },
      { config: { sourceJson: change } },
      { developer: { recording: change } },
      { developer: { runMode: change } },
      { developer: { deepLink: { field: change } } },
      { developer: { deepLink: { open: change } } },
      { debug: { service: { restart: change } } },
      { debug: { service: { output: change } } },
      { debug: { log: { clear: change } } },
      { agent: { report: { copy: change } } },
    ]) {
      const { report, parts } = resolve(branch);
      expect(report.features.some(feature => feature.error)).toBe(true);
      expect(parts.size).toBe(0);
    }
  }
  expect(override).not.toHaveBeenCalled();
});

test("only recheck and form disclosure expose an action, with no arbitrary data fields", () => {
  const definitions: Record<string, { preserve: boolean; data: readonly string[] }> = partDefinitions;
  const entries = Object.entries(definitions).filter(([path]) => path.startsWith("settings.diagnostics."));
  const actions = entries.filter(([, part]) => part.data.some(key => key === "invoke")).map(([path]) => path);
  expect(actions.sort()).toEqual(["settings.diagnostics.developer.deepLink.toggle", "settings.diagnostics.support.check"]);
  const allowed = new Set(["label", "Icon", "placeholder", "service", "tone", "source", "option", "expanded", "busy", "disabled", "invoke"]);
  for (const [path, part] of entries) {
    expect(part.data.every(key => allowed.has(key))).toBe(true);
    if (!actions.includes(path) && !path.endsWith(".heading") && !path.endsWith(".snapshot")) expect(part.preserve).toBe(true);
  }
});
