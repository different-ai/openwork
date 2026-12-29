/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { UIMessage } from "ai";
import type { ComposerDraft } from "../src/app/types";
import type { OpenworkSessionHistory } from "../src/app/lib/openwork-server";
import type { PartHost } from "@openwork/ui/modules";

GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { sessionLayoutPlan } = await import("./session-layout-plan");
const { MemoryRouter } = await import("react-router");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider");
const { DenAuthProvider } = await import("../src/react-app/domains/cloud/den-auth-provider");
const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE } = await import("../src/react-app/domains/connections/cloud-mcp-submit-readiness");
const { useComposerStateStore } = await import("../src/react-app/domains/session/surface/composer-state-store");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
const native = await import("../src/app/lib/opencode-session-native");
const nativeSnapshot = (id: string): OpenworkSessionHistory => ({
  session: { id, title: "Retry test", version: "1", time: { created: 1, updated: 1 } }, messages: [],
});
mock.module("../src/app/lib/opencode-session-native", () => ({
  ...native,
  composeNativeSessionHistory: async (_: unknown, id: string) => nativeSnapshot(id),
  composeNativeSessionHistoryWithRetry: async (_: unknown, target: () => { sessionId: string }) => nativeSnapshot(target().sessionId),
  getNativeSession: async (_: unknown, id: string) => nativeSnapshot(id).session,
  getNativeSessionMessages: async () => [],
}));
const { SessionSurface } = await import("../src/react-app/domains/session/surface/session-surface");
const { sessionHistoryCredential, sessionJobsKey, transcriptKey } = await import("../src/react-app/domains/session/sync/session-sync");
const { sessionHistoryIdentity } = await import("../src/react-app/domains/session/surface/session-history");
const { createSessionErrorUIMessage } = await import("../src/react-app/domains/session/sync/usechat-adapter");
const { interruptedTaskRecoveryPrompt, presentOpencodeSessionError } = await import("../src/react-app/domains/session/sync/session-error");
const { PromptAdmissionUnknownError } = await import("../src/app/lib/opencode");
const originalFetch = globalThis.fetch;
const platform = createDefaultPlatform();
const noop = () => {};
let mounted: { root: Root; host: HTMLElement; queries: QueryClient } | undefined;
let nextSession = 0;

afterEach(async () => {
  if (mounted) {
    const { root, host, queries } = mounted;
    await act(async () => root.unmount());
    queries.clear();
    host.remove();
    mounted = undefined;
  }
  globalThis.fetch = originalFetch;
  useComposerStateStore.setState({ sessions: {}, failedDrafts: {}, pendingMessages: {}, queuedDrafts: {} });
});
afterAll(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  GlobalRegistrator.unregister();
});

const draftText = "Retry this message exactly once";
const otherText = "Keep this newer draft";
const retrySelector = '[data-testid="session-error-card"] [data-testid="session-error-resume"]';
const sendSelector = 'button[aria-label="Run task"]';

async function openSurface(layout?: { host: PartHost; approval?: boolean }) {
  globalThis.fetch = async () => Response.json({ pendingChanges: false });
  const sessionId = `ses_retry_surface_${++nextSession}`;
  const baseUrl = "https://fixture.example";
  const openworkToken = "fixture-token";
  const opencodeBaseUrl = `${baseUrl}/workspace/workspace_fixture/opencode`;
  const client = createOpenworkServerClient({ baseUrl, token: openworkToken });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host, queries };
  const attempts: ComposerDraft[] = [];
  type Sent = { outcome: "sent"; bypassed: boolean };
  const submissions: ReturnType<typeof Promise.withResolvers<Sent>>[] = [];
  const environment = layout ? { host: layout.host } : null;
  const respond = mock(noop);
  const render = (archived: boolean) => act(async () => root.render(<MemoryRouter><QueryClientProvider client={queries}>
    <PlatformProvider value={platform}><DenAuthProvider><DesktopConfigProvider><LocalProvider><ShellConfigProvider><TooltipProvider>
    <WorkspaceProvider client={null} workspaceId="workspace_fixture" selectedWorkspaceRoot="/fixture" openworkServerClient={client}>
      <PublicParts environment={environment}>
      <SessionSurface client={client} workspaceId="workspace_fixture" workspaceRoot="/fixture" sessionId={sessionId} draftScope="fixture-scope"
        activePermission={layout?.approval ? { id: "per_fixture", sessionID: sessionId, permission: "read", patterns: ["notes.md"], always: [], metadata: {}, receivedAt: 1, protocol: "v2" } : undefined}
        respondPermission={respond}
        isControlTarget={false} archived={archived} opencodeBaseUrl={opencodeBaseUrl} openworkToken={openworkToken}
        developerMode={false} modelLabel="Fixture model" modelPickerOpen={false} selectedModel={{ providerID: "fixture", modelID: "fixture" }}
        onModelClick={noop} onModelPickerOpenChange={noop} onModelChange={noop} onOpenConnect={noop} onDraftChange={noop}
        onSendDraft={(draft) => { attempts.push(draft); const request = Promise.withResolvers<Sent>(); submissions.push(request); return request.promise; }}
        cloudMcpSubmissionState={IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE} attachmentsEnabled attachmentsDisabledReason={null}
        modelVariantLabel="Default" modelVariant={null} onModelVariantChange={noop} agentLabel="Default" selectedAgent={null}
        listAgents={async () => []} onSelectAgent={noop} listCommands={async () => []} recentFiles={[]} searchFiles={async () => []} />
      </PublicParts>
    </WorkspaceProvider>
    </TooltipProvider></ShellConfigProvider></LocalProvider></DesktopConfigProvider></DenAuthProvider></PlatformProvider>
  </QueryClientProvider></MemoryRouter>));
  await render(false);
  const jobsKey = [...sessionJobsKey("workspace_fixture", sessionId), sessionHistoryIdentity({
    draftScope: "fixture-scope", opencodeBaseUrl, runtimeWorkspaceId: "workspace_fixture", sessionId,
  }).runtimeOwner, sessionHistoryCredential(openworkToken)];
  const seedRunningJob = () => act(async () => {
    queries.setQueryData(transcriptKey("workspace_fixture", sessionId), [{
      id: "msg_job_owner", role: "user", parts: [{ type: "text", text: "Review notes" }],
    }] satisfies UIMessage[]);
    queries.setQueryData(jobsKey, [{ id: "job_helper", kind: "subagent", childSessionId: "ses_helper", agent: "general", label: "Review notes", startedAt: 1 }]);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  const edit = async (text: string) => { await act(async () => useComposerStateStore.getState().setDraft(sessionId, text)); };
  const click = async (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    if (!button || button.disabled) throw new Error(`Expected actionable ${selector}: ${host.textContent}`);
    await act(async () => button.click());
  };
  const finish = async (succeed: boolean, failure = new Error("You have reached your AI Gateway usage limit.")) => {
    const request = submissions.shift();
    if (!request) throw new Error("Expected a pending submit");
    await act(async () => {
      if (succeed) request.resolve({ outcome: "sent", bypassed: false });
      else request.reject(failure);
    });
  };
  const seedFailedTurn = async () => {
    const user: UIMessage = { id: "msg_original", role: "user", parts: [{ type: "text", text: draftText }] };
    const failed = createSessionErrorUIMessage("msg_failed", presentOpencodeSessionError({ name: "TimeoutError" }));
    await act(async () => { queries.setQueryData(transcriptKey("workspace_fixture", sessionId), [user, failed]); });
  };
  const state = () => {
    const value = useComposerStateStore.getState();
    return { composer: value.sessions[sessionId]?.draft ?? "", failed: Object.values(value.failedDrafts).flat().map((entry) => entry.draft) };
  };
  return { sessionId, host, attempts, edit, click, finish, state, seedFailedTurn, seedRunningJob, render, respond, cachedJobs: () => queries.getQueryData(jobsKey) };
}

test("session layout can move and restore the live composer without losing the draft or disconnecting transcript scroll", async () => {
  const host = createPartHost();
  const surface = await openSurface({ host });
  const viewport = () => surface.host.querySelector<HTMLDivElement>("[data-thread-scroll]");
  const initial = viewport();
  const shell = surface.host.querySelector("[data-session-surface-id]");
  await surface.edit(draftText);
  const editor = surface.host.querySelector("[data-composer-editor]");
  expect(editor).toBeTruthy();
  const plan = sessionLayoutPlan({ session: { layout: {
    render: ({ slots, pane, readOnly }) => (
      <section data-layout={pane} data-read-only={readOnly}>
        <div data-input>{slots.composer}</div>
        <div data-history>{slots.transcript}</div>
      </section>
    ),
  } } });
  await act(async () => host.commit(plan, true));
  expect(host.deferred("session.layout")).toBe(true);
  expect(surface.host.querySelector("[data-composer-editor]")).toBe(editor);
  expect(viewport()).toBe(initial);
  await act(async () => host.commit(plan));
  expect(host.deferred("session.layout")).toBe(false);
  expect(host.errors("session.layout")).toBe(0);
  expect(surface.host.querySelector("[data-session-surface-id]")).toBe(shell);
  expect(surface.host.querySelector('[data-layout="primary"][data-read-only="false"] [data-input] [data-composer-editor]')).toBeTruthy();
  expect(surface.host.querySelector("[data-history] [data-thread-scroll]")).toBe(viewport());
  expect(viewport()?.style.overflowAnchor).toBe("none");
  expect(initial?.isConnected).toBe(false);
  expect(surface.state().composer).toBe(draftText);
  const { useSessionFindStore } = await import("../src/react-app/domains/session/surface/find-store");
  const focusNonce = useSessionFindStore.getState().focusNonce;
  const mac = /Mac/i.test(navigator.platform);
  await act(async () => {
    viewport()?.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: !mac, metaKey: mac }));
  });
  expect(useSessionFindStore.getState().sessionId).toBe(surface.sessionId);
  expect(useSessionFindStore.getState().focusNonce).toBe(focusNonce + 1);
  await act(async () => useSessionFindStore.getState().closeFind());
  await act(async () => host.commit(new Map()));
  expect(surface.host.querySelector("[data-layout]")).toBeNull();
  expect(viewport()?.style.overflowAnchor).toBe("none");
  expect(surface.state().composer).toBe(draftText);
  await surface.click(sendSelector);
  await surface.finish(true);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
});

test("a session layout that omits the composer falls back to one actionable native approval", async () => {
  const host = createPartHost();
  const surface = await openSurface({ host, approval: true });
  const plan = sessionLayoutPlan({ session: { layout: {
    render: ({ slots }) => <div data-incomplete>{slots.transcript}</div>,
  } } });
  await act(async () => host.commit(plan));
  expect(host.errors("session.layout")).toBe(1);
  expect(surface.host.querySelector("[data-incomplete]")).toBeNull();
  const requests = surface.host.querySelectorAll('[data-composer-interaction="permission"]');
  expect(requests).toHaveLength(1);
  const deny = [...requests[0].querySelectorAll("button")].find(button => button.textContent === "Deny");
  if (!deny) throw new Error("Missing native denial");
  await act(async () => deny.click());
  expect(surface.respond).toHaveBeenCalledTimes(1);
  expect(surface.attempts).toHaveLength(0);
  await act(async () => host.commit(new Map()));
  expect(host.errors("session.layout")).toBe(0);
});

test("archiving hides the transcript's background-agent banner without clearing cached jobs", async () => {
  const surface = await openSurface();
  await surface.seedRunningJob();
  const banner = () => surface.host.querySelector("[data-background-agents]");
  const jobs = surface.cachedJobs();
  expect(banner()?.textContent).toContain("1 agent running");
  await surface.render(true);
  expect(surface.host.textContent).toContain("Review notes");
  expect(surface.cachedJobs()).toBe(jobs);
  expect(banner()).toBeNull();
});

for (const newerDraft of [false, true]) for (const retrySucceeds of [false, true]) {
  test(`session surface retries ${newerDraft ? "a stored failed draft" : "a restored composer"} with ${retrySucceeds ? "success" : "a second failure"}`, async () => {
    const surface = await openSurface();
    await surface.edit(draftText);
    await surface.click(sendSelector);
    if (newerDraft) await surface.edit(otherText);
    await surface.finish(false);
    expect(surface.state()).toEqual({ composer: newerDraft ? otherText : draftText, failed: newerDraft ? [draftText] : [] });
    await surface.click(retrySelector);
    expect(surface.state()).toEqual({ composer: newerDraft ? otherText : "", failed: [] });
    expect(surface.attempts.map((attempt) => attempt.text)).toEqual([draftText, draftText]);
    await surface.finish(retrySucceeds);
    expect(surface.attempts).toHaveLength(2);
    expect(surface.state()).toEqual({ composer: newerDraft ? otherText : retrySucceeds ? "" : draftText,
      failed: newerDraft && !retrySucceeds ? [draftText] : [] });
  });
}

test("editing a restored composer removes Retry and sends only the edited draft", async () => {
  const surface = await openSurface();
  const lastActivity = () => useSessionManagementStore.getState().workedAtById[surface.sessionId];
  await surface.edit(draftText);
  await surface.click(sendSelector);
  await surface.finish(false);
  await surface.edit(otherText);
  expect(lastActivity()).toBeUndefined();
  expect(surface.host.querySelector(retrySelector)).toBeNull();
  await surface.click(sendSelector);
  await surface.finish(true);
  expect(lastActivity()).toBeGreaterThan(0);
  expect(surface.attempts.map((attempt) => attempt.text)).toEqual([draftText, otherText]);
  expect(surface.state()).toEqual({ composer: "", failed: [] });
});

test("group assignment Retry sends the unsent draft, never a continuation prompt", async () => {
  const surface = await openSurface();
  await surface.edit(draftText);
  await surface.click(sendSelector);
  const failure = new Error("The group could not be assigned.");
  failure.name = "SessionGroupAssignmentError";
  await surface.finish(false, failure);
  expect(surface.host.querySelector('[data-testid="session-error-card"]')?.textContent).toContain("Retry sending to finish assigning the group");
  await surface.click(retrySelector);
  await surface.finish(true);
  expect(surface.attempts.map((attempt) => attempt.text)).toEqual([draftText, draftText]);
  expect(surface.state()).toEqual({ composer: "", failed: [] });
});

for (const knownFailure of [true, false]) {
  test(`a ${knownFailure ? "rejected" : "unconfirmed"} resume ${knownFailure ? "can retry the same prompt" : "cannot be resent"}`, async () => {
    const surface = await openSurface();
    await surface.seedFailedTurn();
    await surface.click('[data-testid="session-error-resume"]');
    if (knownFailure) {
      await surface.finish(false);
      expect(surface.host.querySelectorAll('[data-testid="session-error-resume"]')).toHaveLength(1);
      expect(surface.host.querySelector(retrySelector)?.getAttribute("aria-label")).toBe("Retry task");
      await surface.click(retrySelector);
      await surface.finish(true);
    } else {
      await surface.finish(false, new PromptAdmissionUnknownError({ messageID: surface.attempts[0]?.messageId }));
      expect(surface.host.querySelector('[data-testid="session-error-resume"]')).toBeNull();
    }
    expect(surface.attempts.map((attempt) => attempt.text)).toEqual(knownFailure
      ? [interruptedTaskRecoveryPrompt, interruptedTaskRecoveryPrompt] : [interruptedTaskRecoveryPrompt]);
    expect(surface.state()).toEqual({ composer: "", failed: [] });
  });
}
