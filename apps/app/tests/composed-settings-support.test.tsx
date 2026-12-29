/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { compose, createPartHost, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";
import type { DesktopIntegrationResult, DesktopIntegrationStatus } from "../src/app/lib/desktop-types";
import type { DebugViewProps } from "../src/react-app/domains/settings/pages/debug-view";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownDOM = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CloudSessionProvider } = await import("../src/react-app/domains/settings/cloud/cloud-session-provider");
const { DesktopIntegrationSection } = await import("../src/react-app/domains/settings/desktop-integration-section");
const { RecoveryView } = await import("../src/react-app/domains/settings/pages/recovery-view");
const { DebugView } = await import("../src/react-app/domains/settings/pages/debug-view");
const { t } = await import("../src/i18n");

type Settings = NonNullable<UI["settings"]>;
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let priorDesktop: PropertyDescriptor | undefined;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };
let queries: InstanceType<typeof QueryClient>;
let seen: object[];
const observe = { id: "observe", render: (props: object) => { seen.push(props); return null; } };
const after = [observe];

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  priorDesktop = Object.getOwnPropertyDescriptor(window, "__OPENWORK_ELECTRON__");
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  environment = { host: createPartHost() };
  queries = new QueryClient();
  seen = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  queries.clear();
  container.remove();
  if (priorDesktop) Object.defineProperty(window, "__OPENWORK_ELECTRON__", priorDesktop);
  else Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
});
afterAll(async () => { if (ownDOM) await GlobalRegistrator.unregister(); });

async function show(view: ReactNode) {
  await act(async () => root.render(
    <PublicParts environment={environment}>
      <QueryClientProvider client={queries}>{view}</QueryClientProvider>
    </PublicParts>
  ));
}

function plan(settings: Settings, choose: Record<string, string> = {}) {
  const app: ClientApp = {
    id: "office", name: "Office", version: "1",
    sources: [{ id: "support", name: "Support", version: "1", entry: "client.tsx", digest: "test",
      files: [], permissions: [], features: {}, exports: { settings } }],
  };
  return compose(app, { app, workspaceId: "test", recording: false }, { choose });
}

async function edit(settings: Settings, choose?: Record<string, string>) {
  const { parts, report } = plan(settings, choose);
  expect(report.features.every(feature => !feature.error)).toBe(true);
  await act(async () => environment.host.commit(parts));
  return report;
}

function assertPrivate(report: ReturnType<typeof plan>["report"]) {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.some(props => "native" in props || "children" in props || "invoke" in props || "slots" in props)).toBe(false);
  expect(JSON.stringify({ seen, report, inspection: inspectPresentation(report.tree, environment.host) })).not.toContain("private-");
}

function button(name: string) {
  const node = [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === name);
  if (!node) throw new Error("Missing button " + name);
  return node;
}
const click = (node: HTMLElement) => act(async () => node.click());

const appImage: DesktopIntegrationStatus = {
  supported: true, state: "not_integrated", ownership: "none", issues: [],
  appImagePath: "/private-app", desktopEntryPath: "/private-launcher", handlerDesktopId: "private-handler",
};

test("AppImage integration keeps manager ownership, a blocked launcher, focus and callback arguments through edits", async () => {
  let status: DesktopIntegrationStatus = { ...appImage, ownership: "external", state: "needs_repair", issues: ["desktop-entry"] };
  const bridge = mock(async (command: string) => {
    if (command === "desktopIntegrationStatus") return status;
    return { ok: false, status, error: "private-desktop-error" };
  });
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: bridge });
  await show(<DesktopIntegrationSection />);
  const check = button("Recheck");
  const manager = button("Use manager launcher");
  check.focus();
  const changes: Settings = { general: { preferences: { desktopIntegration: {
    heading: { label: "Application launcher" }, location: { format: "monospace", after },
    status: { after: [observe, { id: "help", render: ({ needsRepair }) => needsRepair ? <i>Contact support</i> : null }] },
    recheck: { label: "Refresh launcher", after }, useManager: { after },
  } } } };
  const report = await edit(changes);
  expect(document.activeElement).toBe(check);
  expect(button("Refresh launcher")).toBe(check);
  expect(container.querySelector("h3")?.textContent).toBe("Application launcher");
  expect(container.querySelector("h4")?.textContent).toBe("Needs repair");
  expect(container.querySelector("i")?.textContent).toBe("Contact support");
  expect(container.querySelector("p.font-mono")?.textContent).toBe("/private-app");
  expect(manager.disabled).toBe(true);
  expect(environment.host.count("settings.general.preferences.desktopIntegration.remove")).toBe(0);
  await click(manager);
  expect(bridge).toHaveBeenCalledTimes(1);
  status = { ...status, issues: ["protocol-handler"] };
  await click(check);
  expect(manager.disabled).toBe(false);
  await click(manager);
  expect(bridge).toHaveBeenLastCalledWith("desktopIntegrationInstall", { useExternalLauncher: true });
  expect(container.textContent).toContain("private-desktop-error");
  assertPrivate(report);
  await edit(changes, { "settings.general.preferences.desktopIntegration.location.format": "openwork" });
  expect(container.querySelector("p.font-mono")).toBeNull();
  expect(button("Refresh launcher")).toBe(check);
  status = { ...status, state: "managed_externally", issues: [] };
  await click(check);
  expect(manager.isConnected).toBe(false);
  expect(container.querySelector("i")).toBeNull();
  expect(container.querySelector("h4")?.textContent).toBe("Managed by another app");
  await edit({});
  expect(button("Recheck")).toBe(check);
  expect(container.querySelector("h3")?.textContent).toBe("AppImage desktop integration");
  status = { ...status, state: "unsupported", supported: false };
  await click(check);
  expect(container.textContent).toBe("");
  expect(environment.host.count("settings.general.preferences.desktopIntegration.heading")).toBe(0);
});

test("only native controls invoke installation, repair and removal and an in-flight installation survives restore", async () => {
  const pending = Promise.withResolvers<DesktopIntegrationResult>();
  const installed: DesktopIntegrationStatus = { ...appImage, ownership: "openwork", state: "integrated" };
  const bridge = mock(async (command: string) => {
    if (command === "desktopIntegrationStatus") return appImage;
    if (command === "desktopIntegrationInstall") return pending.promise;
    if (command === "desktopIntegrationRemove") return { ok: true, status: appImage };
    throw Error("Unexpected desktop command");
  });
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: bridge });
  const changes: Settings = { general: { preferences: { desktopIntegration: {
    install: { after, before: [{ id: "help", render: () => <button type="button">Guide</button> }] },
    repair: { after }, remove: { after },
  } } } };
  await show(<DesktopIntegrationSection />);
  const install = button("Integrate");
  await edit(changes);
  await click(button("Guide"));
  expect(bridge).toHaveBeenCalledTimes(1);
  await click(install);
  expect(install.disabled).toBe(true);
  expect(seen).toContainEqual({ disabled: true });
  await edit({});
  expect(button("Integrate")).toBe(install);
  await click(install);
  expect(bridge).toHaveBeenCalledTimes(2);
  await act(async () => pending.resolve({ ok: true, status: installed }));
  const report = await edit(changes);
  expect(install.isConnected).toBe(false);
  await click(button("Repair"));
  await click(button("Remove"));
  expect(bridge.mock.calls).toEqual([
    ["desktopIntegrationStatus"], ["desktopIntegrationInstall"], ["desktopIntegrationInstall"], ["desktopIntegrationRemove"],
  ]);
  expect(button("Integrate").disabled).toBe(false);
  assertPrivate(report);
});

test("recovery keeps all three unavailable operations locked and reveals only the current workspace on desktop", async () => {
  const unavailable = mock(() => {});
  const bridge = mock(async () => "private-reveal-error");
  const render = (path: string) => show(
    <RecoveryView workspaceConfigPath={path} anyActiveRuns resetConfigBusy={false} onResetAppConfigDefaults={unavailable}
      configActionStatus="private-config-result" cacheRepairBusy={false} cacheRepairResult="private-cache-result"
      onRepairOpencodeCache={unavailable} dockerCleanupBusy={false} dockerCleanupResult="private-containers-result"
      onCleanupOpenworkDockerContainers={unavailable} />
  );
  await render("/private-first");
  const reveal = container.querySelector("button")!;
  const location = container.querySelector(".font-mono")!;
  const tooltip = container.querySelector('[data-slot="tooltip-trigger"]');
  expect(tooltip).toBeTruthy();
  const changes: Settings = { recovery: {
    desktopRequired: { after },
    config: { heading: { label: "Project settings" }, location: { format: "plain", after },
      reveal: { after }, reset: { after }, unavailable: { after } },
    cache: { heading: { label: "Local cache" }, repair: { after }, unavailable: { after } },
    containers: { heading: { label: "Local containers" }, cleanup: { after }, unavailable: { after } },
  } };
  const report = await edit(changes);
  expect(container.textContent).toContain(t("settings.recovery_requires_desktop"));
  expect(container.querySelector('[data-slot="tooltip-trigger"]')).toBe(tooltip);
  expect([...container.querySelectorAll("h4")].map(node => node.textContent)).toEqual(["Project settings", "Local cache", "Local containers"]);
  expect(location.classList.contains("font-mono")).toBe(false);
  expect(reveal.disabled).toBe(true);
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: bridge });
  await render("");
  expect(reveal.disabled).toBe(true);
  expect(environment.host.count("settings.recovery.desktopRequired")).toBe(0);
  await render("/private-second");
  expect(location.textContent).toBe("/private-second");
  expect(reveal.disabled).toBe(false);
  for (const message of ["recovery_reset_config_unavailable", "recovery_cache_repair_unavailable", "recovery_docker_cleanup_unavailable"] as const) {
    expect(container.textContent).toContain(t(`settings.${message}`));
  }
  for (const node of [...container.querySelectorAll("button")].slice(1)) {
    expect(node.disabled).toBe(true);
    await click(node);
  }
  expect(unavailable).not.toHaveBeenCalled();
  await act(async () => {
    reveal.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(bridge).toHaveBeenCalledWith("__revealItemInDir", "/private-second");
  expect(container.textContent).toContain("private-reveal-error");
  assertPrivate(report);
  await edit({});
  expect(container.querySelector(".font-mono")).toBe(location);
  expect(container.querySelector("h4")?.textContent).toBe(t("settings.workspace_config_title"));
  expect(container.textContent).toContain("private-reveal-error");
});

function debugProps(): DebugViewProps {
  const noop = () => {};
  const pill = { label: "private-status", className: "" };
  const card = { ...pill, lines: ["private-line"], stdout: "private-stdout", stderr: "private-stderr", error: "private-error" };
  return {
    developerMode: true, busy: false, anyActiveRuns: true, opencodeDevModeEnabled: true,
    agentContextDiagnostics: { scopeKey: {}, available: false, onRun: async () => { throw Error("Unavailable"); } },
    agentAccess: { client: null, currentModel: null, workspaceId: "private-agent-workspace" },
    startupPreference: "server", startupLabel: "private-startup", startupStatus: "private-result",
    runtimeSummary: { appVersionLabel: "private-version", appCommitLabel: "", opencodeVersionLabel: "", openworkServerVersionLabel: "" },
    runtimeDebugReportJson: "private-report", bootstrapConfigDebugJson: "private-bootstrap", runtimeDebugStatus: null,
    runtimeConfigStatus: null, runtimeConfigStatusError: null, onCopyRuntimeDebugReport: noop, onExportRuntimeDebugReport: noop,
    developerLogRecordCount: 1, developerLogText: "private-log", developerLogStatus: null,
    onClearDeveloperLog: noop, onCopyDeveloperLog: noop, onExportDeveloperLog: noop,
    electronMigrationAvailable: false, electronMigrationUrl: "https://private-host.invalid/preview", electronMigrationSha256: "private-sha256",
    electronMigrationSha512: "private-sha512", electronMigrationArtifactLabel: "private-artifact", electronMigrationBusy: false,
    electronMigrationStatus: "private-migration", electronPreviewReleaseUrl: "https://private-host.invalid/release",
    onSetElectronMigrationUrl: noop, onSetElectronMigrationSha256: noop, onSetElectronMigrationSha512: noop,
    onOpenElectronPreviewRelease: noop, onResolveElectronAlphaArtifact: noop, onRevealElectronMigrationBackup: noop,
    onPrepareElectronMigrationSnapshot: noop, onInstallElectronPreviewFromTauri: noop, electronAlphaUpdaterAvailable: false,
    electronAlphaUpdaterBusy: false, electronAlphaUpdaterStatus: "private-updater", electronAlphaUpdaterChannel: "stable",
    onSetElectronAlphaUpdaterChannel: noop, onCheckElectronAlphaUpdates: noop, onStopHost: noop, onResetStartupPreference: noop,
    engineSource: "custom", engineCustomBinPath: "/private-bin", engineCustomBinPathLabel: "private-bin",
    onSetEngineSource: noop, onPickEngineBinary: noop, onClearEngineCustomBinPath: noop,
    onOpenResetModal: noop, resetModalBusy: false, resetStatus: null,
    opencodeRestarting: false, openworkServerRestarting: false, opencodeServiceStatus: null, openworkServiceStatus: null,
    opencodeLogStatus: null, openworkLogStatus: null, onCopyOpencodeLogs: noop, onExportOpencodeLogs: noop,
    onCopyOpenworkLogs: noop, onExportOpenworkLogs: noop, serviceRestartError: null, onRestartOpencode: noop,
    onRestartOpenworkServer: noop, openworkCard: card, opencodeConnectCard: { ...card, metricsLines: ["private-metrics"] },
    engineCard: { ...card, execution: { command: "private-engine", args: ["private-arg"], cwd: "/private-cwd",
      env: [{ name: "private-key", value: "private-value", redacted: true }] } },
    openworkServerDiagnostics: null, runtimeWorkspaceId: "private-workspace", openworkServerCapabilities: null,
    pendingPermissions: ["private-permissions"], events: ["private-event"], workspaceDebugEvents: ["private-workspace-event"],
    workspaceDebugEventsStatus: null, safeStringify: JSON.stringify, onClearWorkspaceDebugEvents: noop,
    openworkAuditEntries: [{ id: "private-id", workspaceId: "private-workspace", actor: { type: "remote", tokenHash: "private-hash" },
      action: "private-action", target: "private-target", summary: "private-summary", timestamp: 0 }],
    openworkAuditStatus: pill, openworkAuditError: "private-audit-error", opencodeConnectStatus: null,
    nukeConfigBusy: false, nukeConfigStatus: null, nukePreviewBusy: false, nukeDialogOpen: false, nukeConfirmationText: "",
    nukeDeleteBootstrap: false, nukeManifestPreview: null, onOpenNukeDialog: noop, onCloseNukeDialog: noop,
    onSetNukeConfirmationText: noop, onSetNukeDeleteBootstrap: noop, onConfirmNukeOpenworkAndOpencodeConfig: noop,
  };
}

function debug(props: DebugViewProps) {
  return show(<CloudSessionProvider><DebugView {...props} /></CloudSessionProvider>);
}

test("execution headings, activity and service additions preserve native disclosures and keep raw diagnostics private", async () => {
  const props = debugProps();
  await debug(props);
  const original = container.textContent;
  const output = [...container.querySelectorAll("details")].find(item => item.textContent?.includes("private-stdout"))!;
  output.open = true;
  const summary = output.querySelector("summary")!;
  summary.focus();
  const changes: Settings = { diagnostics: { debug: {
    bootstrap: { heading: { label: "Startup config", after } },
    service: {
      status: { after: [observe, { id: "tip", render: ({ service }) => service === "engine" ? <i>Engine help</i> : null }] },
      execution: {
        heading: { label: "Local process", after }, command: { label: "Command line", after },
        directory: { label: "Working folder", after }, environment: { label: "Process environment", after },
      },
      output: { stdout: { label: "Standard output", after }, stderr: { label: "Standard error", after } },
    },
    sdk: { heading: { label: "Client connection", after }, status: { after } },
    agentAccess: { heading: { after } }, server: { capabilities: { heading: { label: "Features", after } } },
    activity: {
      audit: { heading: { label: "Audit trail", after }, status: { after } },
      permissions: { heading: { label: "Requests", after } }, events: { heading: { label: "Recent changes", after } },
      workspace: { heading: { label: "Workspace changes", after } },
    },
  } } };
  const report = await edit(changes);
  expect(document.activeElement).toBe(summary);
  expect(output.open).toBe(true);
  expect(environment.host.count("settings.diagnostics.debug.service.output.stdout")).toBe(2);
  expect(environment.host.count("settings.diagnostics.debug.service.execution.heading")).toBe(1);
  expect(environment.host.count("settings.diagnostics.debug.agentAccess.heading")).toBe(1);
  expect(container.querySelectorAll("i")).toHaveLength(1);
  expect(output.textContent).toContain("Standard output");
  expect(output.textContent).toContain("Standard error");
  for (const text of ["Startup config", "Command line", "Working folder", "Process environment", "Client connection",
    "Audit trail", "Workspace changes", "private-key", "private-value", "private-engine private-arg", "private-cwd",
    "private-stdout", "private-stderr", "private-error", "private-hash", "private-audit-error", "private-permissions",
    "private-event", "private-workspace-event", "private-log", "private-bootstrap"]) {
    expect(container.textContent).toContain(text);
  }
  expect(seen).toContainEqual({ service: "engine", label: "Command line" });
  assertPrivate(report);
  await edit(changes, { "settings.diagnostics.debug.service.output.stdout.label": "openwork" });
  expect(output.textContent).not.toContain("Standard output");
  expect(output.textContent).toContain("Standard error");
  await edit({});
  expect(output.open).toBe(true);
  expect(document.activeElement).toBe(summary);
  expect(container.textContent).toBe(original);
  await debug({ ...props, developerMode: false });
  expect(container.textContent).toBe("");
  expect(environment.host.count("settings.diagnostics.debug.service.execution.heading")).toBe(0);
});

test("startup and gated migration additions leave the focused artifact and every operation with its native owner", async () => {
  const stop = mock(() => {});
  const reset = mock(() => {});
  const change = mock((_channel: DebugViewProps["electronAlphaUpdaterChannel"]) => {});
  const prepare = mock(() => {});
  const install = mock(() => {});
  const privileged = mock(() => {});
  const props = { ...debugProps(), onStopHost: stop, onResetStartupPreference: reset, onSetElectronAlphaUpdaterChannel: change,
    onPrepareElectronMigrationSnapshot: prepare, onInstallElectronPreviewFromTauri: install, onOpenResetModal: privileged,
    onConfirmNukeOpenworkAndOpencodeConfig: privileged, onOpenNukeDialog: privileged };
  const changes: Settings = { diagnostics: { debug: {
    tools: {
      engine: { heading: { label: "Local service", after }, source: { label: "Source", after }, binary: { label: "Program", after } },
      startup: { heading: { label: "Startup options", after }, mode: { icon: () => <svg data-mode="" /> },
        switchHost: { after }, reset: { icon: () => <svg data-reset="" /> } },
    },
    recovery: { heading: { label: "Recovery tools", after } },
    migration: { heading: { label: "Preview migration", after }, release: { icon: () => <svg data-release="" /> },
      resolve: { after }, prepare: { after }, backup: { after } },
    updates: { heading: { label: "Preview updates", after }, feed: { after }, check: { after } },
  } } };
  await debug(props);
  const report = await edit(changes);
  expect(environment.host.count("settings.diagnostics.debug.tools.engine.binary")).toBe(0);
  expect(environment.host.count("settings.diagnostics.debug.migration.prepare")).toBe(0);
  expect(environment.host.count("settings.diagnostics.debug.updates.feed")).toBe(0);
  Reflect.set(window, "__OPENWORK_ELECTRON__", {});
  const available = { ...props, electronMigrationAvailable: true, electronAlphaUpdaterAvailable: true };
  await debug({ ...available, busy: true, electronMigrationBusy: true, electronAlphaUpdaterBusy: true, nukePreviewBusy: true });
  expect(environment.host.count("settings.diagnostics.debug.updates.feed")).toBe(2);
  expect(seen).toContainEqual({ option: "alpha", disabled: true });
  expect(seen).toContainEqual({ option: "stable", disabled: true });
  for (const name of [t("settings.switch"), "Use alpha feed", "Return to stable", "Preparing…", "Start install handoff…",
    t("settings.nuke_previewing"), t("settings.reset_button")]) {
    expect(button(name).disabled).toBe(true);
    await click(button(name));
  }
  for (const callback of [stop, change, prepare, install, privileged]) expect(callback).not.toHaveBeenCalled();
  await debug(available);
  const hash = container.querySelector<HTMLInputElement>('input[placeholder="recommended"]')!;
  const details = hash.closest("details")!;
  details.open = true;
  hash.focus();
  hash.setSelectionRange(2, 6);
  await edit({});
  expect(hash.value).toBe("private-sha512");
  expect(document.activeElement).toBe(hash);
  expect(container.querySelector("[data-mode]")).toBeNull();
  await edit(changes);
  expect(document.activeElement).toBe(hash);
  expect([hash.selectionStart, hash.selectionEnd]).toEqual([2, 6]);
  expect(details.open).toBe(true);
  expect(container.querySelector("[data-mode]")).toBeTruthy();
  expect(button(t("settings.reset_startup_pref")).querySelector("[data-reset]")).toBeTruthy();
  expect(button("Alpha release").querySelector("[data-release]")).toBeTruthy();
  expect(container.textContent).toContain("private-bin");
  expect(container.textContent).toContain("private-startup");
  await click(button(t("settings.switch")));
  await click(button(t("settings.reset_startup_pref")));
  await click(button("Use alpha feed"));
  await click(button("Return to stable"));
  await click(button("Prepare migration data"));
  expect(stop).toHaveBeenCalledTimes(1);
  expect(reset).toHaveBeenCalledTimes(1);
  expect(change.mock.calls).toEqual([["alpha"], ["stable"]]);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(install).not.toHaveBeenCalled();
  expect(privileged).not.toHaveBeenCalled();
  assertPrivate(report);
  await debug(props);
  expect(hash.isConnected).toBe(false);
  expect(environment.host.count("settings.diagnostics.debug.updates.feed")).toBe(0);
});

test("a live debug edit leaves the native confirmation, focus, cancellation and pending guard intact", async () => {
  const confirm = mock(() => {});
  const close = mock(() => {});
  const props = { ...debugProps(), nukeDialogOpen: true, nukeConfirmationText: "private-draft",
    onCloseNukeDialog: close, onConfirmNukeOpenworkAndOpencodeConfig: confirm };
  Reflect.set(window, "__OPENWORK_ELECTRON__", {});
  await debug(props);
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  const input = dialog.querySelector<HTMLInputElement>('input[type="text"]')!;
  const action = dialog.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-action"]')!;
  const cancel = dialog.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!;
  input.focus();
  input.setSelectionRange(2, 5);
  const report = await edit({ diagnostics: { debug: {
    recovery: { heading: { label: "Restore defaults", after } }, tools: { startup: { switchHost: { after } } },
  } } });
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
  expect(input.value).toBe("private-draft");
  expect(dialog.textContent).toContain(t("settings.nuke_confirmation_label"));
  expect(action.disabled).toBe(true);
  await click(action);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(confirm).not.toHaveBeenCalled();
  assertPrivate(report);
  await debug({ ...props, nukeConfirmationText: "NUKE", nukePreviewBusy: true });
  expect(input.disabled).toBe(true);
  expect(action.disabled).toBe(true);
  await edit({});
  expect(action.isConnected).toBe(true);
  await debug({ ...props, nukeConfirmationText: "NUKE" });
  expect(action.disabled).toBe(false);
  await click(cancel);
  expect(close).toHaveBeenCalledTimes(1);
  expect(confirm).not.toHaveBeenCalled();
});

test("untyped settings edits cannot take over actions, change warnings, inject a path or configure confirmations", () => {
  const rejected = (settings: unknown) => {
    const { report, parts } = plan(settings as Settings);
    expect(report.features.some(feature => feature.error)).toBe(true);
    expect(parts.size).toBe(0);
  };
  for (const override of [{ visible: false }, { wrap: () => null }, { render: () => null }, { action: () => {} }, { disabled: false }]) {
    for (const key of ["install", "repair", "remove", "useManager", "recheck", "status", "location"]) {
      rejected({ general: { preferences: { desktopIntegration: { [key]: override } } } });
    }
    rejected({ recovery: { config: { reset: override } } });
    rejected({ recovery: { config: { reveal: override } } });
    rejected({ recovery: { cache: { repair: override } } });
    rejected({ recovery: { containers: { cleanup: override } } });
    rejected({ diagnostics: { debug: { service: { execution: { command: override } } } } });
    rejected({ diagnostics: { debug: { tools: { startup: { switchHost: override } } } } });
    rejected({ diagnostics: { debug: { updates: { feed: override } } } });
    rejected({ diagnostics: { debug: { migration: { prepare: override } } } });
  }
  rejected({ recovery: { config: { unavailable: { label: "Available" } } } });
  rejected({ recovery: { config: { location: { format: "hidden" } } } });
  rejected({ general: { preferences: { desktopIntegration: { location: { path: "/private-other" } } } } });
  rejected({ diagnostics: { debug: { migration: { install: { action: () => {} } } } } });
  rejected({ diagnostics: { debug: { recovery: { confirm: { action: () => {} } } } } });
});
