/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { UIMessage } from "ai";
import type { ComposerDraft, ModelOption, ModelRef } from "../src/app/types";
import type { OpenworkSessionHistory } from "../src/app/lib/openwork-server";
import type { PartHost } from "@openwork/ui/modules";

const runtimeQueueMicrotask = globalThis.queueMicrotask;
const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "https://web.example/" });
globalThis.queueMicrotask = runtimeQueueMicrotask;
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
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE } = await import("../src/react-app/domains/connections/cloud-mcp-submit-readiness");
const { useComposerStateStore } = await import("../src/react-app/domains/session/surface/composer-state-store");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
const { useSessionModelStore } = await import("../src/react-app/domains/session/surface/session-model-store");
const { markComposerAutoSend } = await import("../src/react-app/domains/session/surface/composer-auto-send");
const { DEFAULT_MODEL } = await import("../src/app/constants");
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
const { useProviderCredentialHealth } = await import("../src/react-app/domains/connections/provider-auth/credential-health");
const { rememberFailedTurn } = await import("../src/app/lib/analytics");
const { taskTurns, taskTurnScope, trackTaskTurn } = await import("../src/react-app/domains/session/sync/task-turn-analytics");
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
  useProviderCredentialHealth.setState({ entries: {}, revisions: {}, modelDenials: {} });
  setSystemTime();
  globalThis.fetch = originalFetch;
  useComposerStateStore.setState({ sessions: {}, failedDrafts: {}, pendingMessages: {}, queuedDrafts: {} });
});
// React Query reports cache changes on a timer by default, which can fire after act() has returned.
notifyManager.setScheduler(queueMicrotask);
afterAll(async () => {
  notifyManager.setScheduler((notify) => setTimeout(notify, 0));
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const draftText = "Retry this message exactly once";
const otherText = "Keep this newer draft";
const retrySelector = '[data-testid="session-error-card"] [data-testid="session-error-resume"]';
const sendSelector = 'button[aria-label="Run task"]';

const fixtureModel: ModelRef = { providerID: "fixture", modelID: "fixture" };
const gatewayModel = (title: string, credential: string, model = "1"): ModelOption => ({
  providerID: `ipr_${"0".repeat(26)}`,
  modelID: `gwm_${"0".repeat(26)}_${credential.repeat(26)}_${model.repeat(26)}`,
  title, source: "gateway", isFree: false, behaviorTitle: "", behaviorLabel: "", behaviorDescription: "", behaviorValue: null,
});
const rejected = gatewayModel("Rejected", "1");
const alternative = gatewayModel("Healthy", "2");
const rejection = new Error(JSON.stringify({
  error: { source: "openwork_gateway", code: "openwork_gateway_key_rejected", message: "private upstream details" },
}));
const continueSelector = '[data-testid="session-error-continue"]';
function SignedInMember({ children }: { children: ReactNode }) {
  return <DenAuthContext.Provider value={{
    status: "signed_in", isSignedIn: true, verifiedIdentity: { principalId: "member", organizationId: "org" },
    user: null, error: null, refresh: async () => {},
  }}>{children}</DenAuthContext.Provider>;
}

async function openSurface(
  initialModel = fixtureModel, retired: "pending" | "unavailable" = "pending", layout?: { host: PartHost; approval?: boolean }, track = false,
  modelOptions?: ModelOption[],
) {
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
  const submittedModels: ModelRef[] = [];
  type Sent = { outcome: "sent"; bypassed: boolean };
  const submissions: ReturnType<typeof Promise.withResolvers<Sent>>[] = [];
  const environment = layout ? { host: layout.host } : null;
  const Auth = modelOptions ? SignedInMember : DenAuthProvider;
  const respond = mock(noop);
  const render = (archived: boolean, selectedModel = initialModel, shownSession = sessionId) => act(async () => root.render(<MemoryRouter><QueryClientProvider client={queries}>
    <PlatformProvider value={platform}><Auth><DesktopConfigProvider><LocalProvider><ShellConfigProvider><TooltipProvider>
    <WorkspaceProvider client={null} workspaceId="workspace_fixture" selectedWorkspaceRoot="/fixture" openworkServerClient={client}>
      <PublicParts environment={environment}>
      <SessionSurface key={shownSession} client={client} workspaceId="workspace_fixture" workspaceType="local" workspaceRoot="/fixture" sessionId={shownSession} draftScope="fixture-scope"
        activePermission={layout?.approval ? { id: "per_fixture", sessionID: shownSession, permission: "read", patterns: ["notes.md"], always: [], metadata: {}, receivedAt: 1, protocol: "v2" } : undefined}
        respondPermission={respond}
        isControlTarget={false} archived={archived} opencodeBaseUrl={opencodeBaseUrl} openworkToken={openworkToken}
        developerMode={false} modelLabel="Fixture model" modelPickerOpen={false} selectedModel={selectedModel} modelOptions={modelOptions}
        resolveModelAvailability={(model) => model?.providerID !== DEFAULT_MODEL.providerID ? { status: "available" }
          : retired === "pending" ? { status: "pending" } : { status: "unavailable", reason: "provider_blocked" }}
        onModelClick={noop} onModelPickerOpenChange={noop} onModelChange={noop} onOpenConnect={noop} onDraftChange={noop}
        onSendDraft={async (draft, id, _prepared, _agent, origin, onTurnStarted) => {
          attempts.push(draft);
          submittedModels.push(useSessionModelStore.getState().bySessionId[id]?.model ?? selectedModel);
          const request = Promise.withResolvers<Sent>();
          submissions.push(request);
          if (!track) return request.promise;
          const turn = trackTaskTurn({ baseUrl: opencodeBaseUrl, sessionId: id, origin: origin ?? "composer", draft, textLength: draft.text.length });
          onTurnStarted?.(turn);
          await turn.send(async () => { await request.promise; });
          const scope = taskTurnScope(opencodeBaseUrl, id);
          taskTurns.assistant(scope, "retry-reply", draft.messageId);
          taskTurns.output(scope, "retry-reply", true);
          taskTurns.complete(scope, draft.messageId);
          return request.promise;
        }}
        cloudMcpSubmissionState={IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE} attachmentsEnabled attachmentsDisabledReason={null}
        modelVariantLabel="Default" modelVariant={null} onModelVariantChange={noop} agentLabel="Default" selectedAgent={null}
        listAgents={async () => []} onSelectAgent={noop} listCommands={async () => []} recentFiles={[]} searchFiles={async () => []} />
      </PublicParts>
    </WorkspaceProvider>
    </TooltipProvider></ShellConfigProvider></LocalProvider></DesktopConfigProvider></Auth></PlatformProvider>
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
  const seedFailedTurn = async (previousTurn?: string, failure?: Error, includeLiveError = false) => {
    const user: UIMessage = { id: "msg_original", role: "user", parts: [{ type: "text", text: draftText }] };
    const failed = createSessionErrorUIMessage("msg_failed", presentOpencodeSessionError(failure ?? { name: "TimeoutError" }, undefined, initialModel));
    if (previousTurn) rememberFailedTurn(failed, previousTurn);
    const live = createSessionErrorUIMessage(`${sessionId}:${user.id}`, presentOpencodeSessionError(failure, undefined, initialModel), { parentID: user.id });
    await act(async () => { queries.setQueryData(transcriptKey("workspace_fixture", sessionId), [user, failed, ...(includeLiveError ? [live] : [])]); });
    return async () => act(async () => {
      queries.setQueryData(transcriptKey("workspace_fixture", sessionId), [
        user, failed,
        { id: "msg_continue", role: "user", parts: [{ type: "text", text: interruptedTaskRecoveryPrompt }] },
        { id: "msg_answer", role: "assistant", parts: [{ type: "text", text: "Finished the task." }] },
        live,
      ] satisfies UIMessage[]);
    });
  };
  const state = () => {
    const value = useComposerStateStore.getState();
    return { composer: value.sessions[sessionId]?.draft ?? "", failed: Object.values(value.failedDrafts).flat().map((entry) => entry.draft) };
  };
  const owner = sessionHistoryIdentity({ draftScope: "fixture-scope", opencodeBaseUrl, runtimeWorkspaceId: "workspace_fixture", sessionId }).owner;
  const waitForFirstSend = (persistent?: ComposerDraft["persistent"]) => act(async () => markComposerAutoSend(sessionId, { scopeKey: owner, persistent, composer: {
    draft: draftText, plainTextOnly: true, attachments: [], mentions: {}, pasteParts: [], revertMessageId: null,
  } }));
  return { sessionId, waitForFirstSend, host, attempts, submittedModels, edit, click, finish, state, seedFailedTurn, seedRunningJob, render, respond, cachedJobs: () => queries.getQueryData(jobsKey) };
}

for (const source of ["direct", "transcript"] as const) {
  test(`${source}: Continue with switches credentials and submits only the failed turn once`, async () => {
    const surface = await openSurface(rejected, "pending", undefined, false, [
      rejected, gatewayModel("Same key", "1", "2"), { ...gatewayModel("No credit", "3"), problem: "Out of credit" }, alternative,
    ]);
    if (source === "direct") {
      await surface.edit(draftText);
      await surface.click(sendSelector);
      await surface.edit(otherText);
      await surface.finish(false, rejection);
    } else {
      await surface.seedFailedTurn(undefined, rejection);
      await surface.edit(otherText);
    }
    expect(surface.host.textContent).toContain("Key rejected");
    expect(surface.host.textContent).not.toContain("private upstream details");
    expect(surface.host.querySelectorAll(continueSelector)).toHaveLength(1);
    expect(surface.host.querySelector(retrySelector)).toBeNull();
    const button = surface.host.querySelector<HTMLButtonElement>(continueSelector)!;
    expect(button.textContent).toBe("Continue with Healthy");
    await act(async () => { button.click(); button.click(); });
    expect(surface.attempts.map(item => item.text)).toEqual(source === "direct"
      ? [draftText, draftText] : [interruptedTaskRecoveryPrompt]);
    expect(surface.submittedModels.at(-1)?.modelID).toBe(alternative.modelID);
    await surface.finish(true);
    expect(surface.state()).toEqual({ composer: otherText, failed: [] });
  });
}

test("a late session error and a saved assistant error share one continuation after switching models", async () => {
  const surface = await openSurface(rejected, "pending", undefined, false, [rejected, alternative]);
  const receiveReply = await surface.seedFailedTurn(undefined, rejection, true);
  expect(surface.host.querySelectorAll(continueSelector)).toHaveLength(1);
  await act(async () => useSessionModelStore.getState().setModel(surface.sessionId, alternative));
  expect(surface.attempts).toHaveLength(0);
  expect(surface.host.querySelector(continueSelector)?.textContent).toBe("Continue with Healthy");
  await surface.click(continueSelector);
  expect(surface.attempts.map(item => item.text)).toEqual([interruptedTaskRecoveryPrompt]);
  expect(surface.submittedModels.at(-1)?.modelID).toBe(alternative.modelID);
  await surface.finish(true);
  await receiveReply();
  expect(surface.host.textContent).toContain("Finished the task.");
  expect(surface.host.textContent?.match(/Key rejected/g)).toHaveLength(1);
  expect(surface.host.querySelector(continueSelector)).toBeNull();
});

test("changing models never retries by itself and the choice is scoped to the latest writable turn", async () => {
  const third = gatewayModel("Chosen", "3");
  const surface = await openSurface(rejected, "pending", undefined, false, [rejected, alternative, third]);
  await surface.seedFailedTurn(undefined, rejection);
  expect(surface.host.querySelector(continueSelector)?.textContent).toBe("Continue with Healthy");
  await act(async () => useSessionModelStore.getState().setModel(surface.sessionId, third));
  expect(surface.host.querySelector(continueSelector)?.textContent).toBe("Continue with Chosen");
  const old = surface.host.querySelector<HTMLButtonElement>(continueSelector)!;
  await surface.render(true);
  expect(surface.host.querySelector(continueSelector)).toBeNull();
  await surface.render(false, rejected, "ses_other");
  await act(async () => old.click());
  expect(surface.host.querySelector(continueSelector)).toBeNull();
  expect(surface.attempts).toHaveLength(0);
});

test("a failed key with no healthy alternative cannot offer a misleading switch", async () => {
  const surface = await openSurface(rejected, "pending", undefined, false, [
    rejected, gatewayModel("Same key", "1", "3"), { ...alternative, disabled: true },
  ]);
  await surface.seedFailedTurn(undefined, rejection);
  expect(surface.host.textContent).toContain("Change model");
  expect(surface.host.querySelector(continueSelector)).toBeNull();
  expect(surface.attempts).toHaveLength(0);
});

test("a rejected provider keeps the draft until the user explicitly sends anyway", async () => {
  const surface = await openSurface();
  useProviderCredentialHealth.getState().observe("workspace_fixture", fixtureModel.providerID, "rejected", Date.now());
  await surface.edit(draftText);
  await surface.click(sendSelector);
  expect(surface.attempts).toHaveLength(0);
  expect(surface.state()).toEqual({ composer: draftText, failed: [] });
  expect(surface.host.querySelector('[data-testid="session-error-gateway-connect"]')).toBeTruthy();
  expect(surface.host.querySelector(retrySelector)?.getAttribute("aria-label")).toBe("Send anyway");
  await surface.click(retrySelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
});

test("reconnecting allows the preserved draft to send normally", async () => {
  const surface = await openSurface();
  const health = useProviderCredentialHealth.getState();
  health.observe("workspace_fixture", fixtureModel.providerID, "rejected", Date.now());
  await surface.edit(draftText);
  await surface.click(sendSelector);
  expect(surface.attempts).toHaveLength(0);
  health.changed("workspace_fixture", fixtureModel.providerID);
  await surface.click(sendSelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
});

test("a denied model offers Change model and leaves other models on that provider usable", async () => {
  const surface = await openSurface();
  useProviderCredentialHealth.getState().denyModel("workspace_fixture", fixtureModel.providerID, fixtureModel.modelID, Date.now());
  await surface.edit(draftText);
  await surface.click(sendSelector);
  expect(surface.attempts).toHaveLength(0);
  expect(surface.host.querySelector('[data-testid="session-error-card"]')?.textContent).toContain("Change model");
  expect(surface.state().composer).toBe(draftText);
  await act(async () => useSessionModelStore.getState().setModel(surface.sessionId, { ...fixtureModel, modelID: "other" }));
  await surface.click(sendSelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
});

for (const [kind, hint] of [
  ["provider-payment-required", "billing"],
  ["model-unavailable", "unavailable"],
] as const) test(`a recent ${kind} keeps the draft and offers a model change or one deliberate send`, async () => {
  const surface = await openSurface();
  useProviderCredentialHealth.getState().denyModel("workspace_fixture", fixtureModel.providerID, fixtureModel.modelID, Date.now(), kind);
  await surface.edit(draftText);
  await surface.click(sendSelector);
  expect(surface.attempts).toHaveLength(0);
  const card = surface.host.querySelector('[data-testid="session-error-card"]');
  expect(card?.textContent).toContain(hint);
  expect(card?.textContent).toContain("Change model");
  expect(surface.state().composer).toBe(draftText);
  expect(surface.host.querySelector(retrySelector)?.getAttribute("aria-label")).toBe("Send anyway");
  await surface.click(retrySelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
});

test("an interrupted task warns before resuming and preserves the continuation", async () => {
  const surface = await openSurface();
  await surface.seedFailedTurn();
  useProviderCredentialHealth.getState().observe("workspace_fixture", fixtureModel.providerID, "rejected", Date.now());
  await surface.click('[data-testid="session-error-resume"]');
  expect(surface.attempts).toHaveLength(0);
  await surface.click(retrySelector);
  expect(surface.attempts.map(item => item.text)).toEqual([interruptedTaskRecoveryPrompt]);
  await surface.finish(true);
});

test("a held first message can be sent once without replacing a newer draft", async () => {
  const surface = await openSurface();
  useProviderCredentialHealth.getState().observe("workspace_fixture", fixtureModel.providerID, "rejected", Date.now());
  await surface.edit(otherText);
  await surface.waitForFirstSend();
  await surface.render(false);
  expect(surface.attempts).toHaveLength(0);
  expect(surface.state()).toEqual({ composer: otherText, failed: [draftText] });
  await surface.click(retrySelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
  expect(surface.state()).toEqual({ composer: otherText, failed: [] });
});

test("Send anyway does not confirm a newer rejection", async () => {
  const surface = await openSurface();
  const health = useProviderCredentialHealth.getState();
  health.observe("workspace_fixture", fixtureModel.providerID, "rejected", Date.now());
  await surface.edit(draftText);
  await surface.click(sendSelector);
  setSystemTime(new Date(Date.now() + 1_000));
  health.observe("workspace_fixture", fixtureModel.providerID, "rejected", Date.now());
  await surface.click(retrySelector);
  expect(surface.attempts).toHaveLength(0);
  expect(surface.state().composer).toBe(draftText);
  await surface.click(retrySelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
});

test("gateway credentials stay on their own recovery path", async () => {
  const surface = await openSurface({ ...fixtureModel, providerID: "ipr_fixture" });
  useProviderCredentialHealth.getState().observe("workspace_fixture", "ipr_fixture", "rejected", Date.now());
  await surface.edit(draftText);
  await surface.click(sendSelector);
  expect(surface.attempts.map(item => item.text)).toEqual([draftText]);
  await surface.finish(true);
});

test("session layout can move and restore the live composer without losing the draft or disconnecting transcript scroll", async () => {
  const host = createPartHost();
  const surface = await openSurface(fixtureModel, "pending", { host });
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
  const surface = await openSurface(fixtureModel, "pending", { host, approval: true });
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

for (const change of ["none", "newer draft", "revoked", "model", "provider"] as const) {
  test(`Retry sending preserves Persistent and checks the original route and approval (change: ${change})`, async () => {
    const surface = await openSurface();
    let approved = true;
    const persistent = { ...fixtureModel, current: () => approved, pin: "research:1:" + "f".repeat(64), variant: "ow_persist_" + "e".repeat(24) };
    await surface.waitForFirstSend(persistent);
    await surface.render(false);
    expect(surface.attempts[0]?.persistent).toBe(persistent);
    if (change === "newer draft") await surface.edit(otherText);
    await surface.finish(false, new Error("Could not load models."));
    expect(surface.attempts).toHaveLength(1);
    expect(surface.host.querySelector(retrySelector)?.getAttribute("aria-label")).toBe("Retry with Persistent");
    if (change === "revoked") approved = false;
    if (change === "model" || change === "provider") {
      await surface.render(false, { ...fixtureModel, [change === "model" ? "modelID" : "providerID"]: "other" });
    }
    await surface.click(retrySelector);
    if (change === "none" || change === "newer draft") {
      expect(surface.attempts[1]?.persistent).toBe(persistent);
      expect(surface.attempts[1]?.text).toBe(draftText);
      await surface.finish(true);
      expect(surface.state()).toEqual({ composer: change === "newer draft" ? otherText : "", failed: [] });
    } else {
      expect(surface.attempts).toHaveLength(1);
      expect([surface.state().composer, ...surface.state().failed].filter(Boolean)).toEqual([draftText]);
      expect(surface.host.querySelector('[data-testid="session-error-card"]')?.textContent).toContain("Choose another effort");
    }
  });
}

test("a model the engine does not have keeps the draft and offers Change model", async () => {
  const surface = await openSurface();
  await surface.edit(draftText);
  await surface.click(sendSelector);
  await surface.finish(false, new Error(JSON.stringify({
    name: "ProviderModelNotFoundError", data: { providerID: "opencode", modelID: "big-pickle", suggestions: [] },
  })));
  expect(surface.state()).toEqual({ composer: draftText, failed: [] });
  const card = surface.host.querySelector('[data-testid="session-error-card"]');
  expect(card?.textContent).toContain("Model opencode/big-pickle is not available.");
  expect([...card?.querySelectorAll("button") ?? []].map((button) => button.textContent)).toContain("Change model");
  expect(surface.attempts).toHaveLength(1);
});

test("a first message waits for a usable starting model instead of going out on the retired default", async () => {
  const surface = await openSurface(DEFAULT_MODEL);
  await act(async () => markComposerAutoSend(surface.sessionId));
  await surface.edit(draftText);
  expect(surface.attempts).toHaveLength(0);
  await surface.render(false, fixtureModel);
  expect(surface.attempts.map((attempt) => attempt.text)).toEqual([draftText]);
});

test("a first message stops waiting when no starting model arrives", async () => {
  const surface = await openSurface(DEFAULT_MODEL);
  await act(async () => markComposerAutoSend(surface.sessionId));
  await surface.edit(draftText);
  expect(surface.attempts).toHaveLength(0);
  setSystemTime(new Date(Date.now() + 21_000));
  await surface.edit(`${draftText}.`);
  expect(surface.attempts).toHaveLength(1);
});

test("a waiting first message goes out once on a model the person picks", async () => {
  const surface = await openSurface(DEFAULT_MODEL, "unavailable");
  await surface.waitForFirstSend();
  await surface.render(false);
  expect(surface.attempts).toHaveLength(0);
  await act(async () => useSessionModelStore.getState().setModel(surface.sessionId, fixtureModel));
  await surface.finish(true);
  setSystemTime(new Date(Date.now() + 21_000));
  await surface.render(false, fixtureModel);
  expect(surface.attempts.map((attempt) => attempt.text)).toEqual([draftText]);
});

test("a waiting first message can be stopped and is kept", async () => {
  const surface = await openSurface(DEFAULT_MODEL, "unavailable");
  await surface.waitForFirstSend();
  await surface.render(false);
  await surface.click('button[aria-label="Stop"]');
  setSystemTime(new Date(Date.now() + 21_000));
  await surface.render(false, fixtureModel);
  expect(surface.attempts).toHaveLength(0);
  expect(surface.state().failed).toEqual([draftText]);
});

test("editing a waiting first message sends the edited text", async () => {
  const surface = await openSurface(DEFAULT_MODEL, "unavailable");
  await act(async () => markComposerAutoSend(surface.sessionId));
  await surface.edit(draftText);
  const editor = surface.host.querySelector("[data-composer-editor]");
  if (!editor) throw new Error("Expected the composer editor");
  // The editor schedules its paint on the first test window this process opened, so paint it here.
  Reflect.get(editor, "__lexicalEditor").update(() => {}, { discrete: true });
  expect(editor.textContent).toContain(draftText);
  await surface.edit(otherText);
  await surface.render(false, fixtureModel);
  expect(surface.attempts.map((attempt) => attempt.text)).toEqual([otherText]);
});

test("switching chats does not restart the first message's wait", async () => {
  const surface = await openSurface(DEFAULT_MODEL);
  await surface.waitForFirstSend();
  await surface.render(false, DEFAULT_MODEL, "ses_other_chat");
  setSystemTime(new Date(Date.now() + 21_000));
  await surface.render(false, DEFAULT_MODEL, "ses_other_chat");
  expect(surface.attempts).toHaveLength(0);
  await surface.render(false);
  expect(surface.attempts.map((attempt) => attempt.text)).toEqual([draftText]);
  await surface.finish(false);
  expect([surface.state().composer, ...surface.state().failed].filter(Boolean)).toEqual([draftText]);
});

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

test("preparation failures keep the original start time, draft and failed-turn link through another failed retry", async () => {
  const surface = await openSurface();
  const events = (name: string) => (globalThis.__openwork?.events(500) ?? []).filter(event => event.name === "analytics." + name);
  const before = events("task_turn_retry").length;
  const started = Date.now();
  setSystemTime(started);
  await surface.edit(draftText);
  await surface.click(sendSelector);
  setSystemTime(started + 900);
  await surface.finish(false);
  expect(surface.state()).toEqual({ composer: draftText, failed: [] });
  expect(events("task_message_sent").at(-1)?.data).toMatchObject({ workspace_type: "local" });
  const failed = events("task_send_failed").at(-1)?.data;
  expect(failed).toMatchObject({ failure_stage: "preparation", preparation_step: "workspace",
    duration_ms: 900, time_to_dispatch_ms: null, time_to_acceptance_ms: null });
  expect(JSON.stringify(failed)).not.toContain(draftText);
  await surface.click(retrySelector);
  await surface.finish(false);
  expect(surface.attempts.map(draft => draft.text)).toEqual([draftText, draftText]);
  expect(surface.state()).toEqual({ composer: draftText, failed: [] });
  expect(events("task_turn_retry")).toHaveLength(before + 1);
  if (!failed || typeof failed !== "object" || !("turn_id" in failed)) throw new Error("Missing failed turn");
  expect(events("task_turn_retry").at(-1)?.data).toMatchObject({ previous_turn_id: failed.turn_id, retry_kind: "draft" });
});

test("an uncertain submission during sandbox transition cannot restore a second copy for resending", async () => {
  const surface = await openSurface();
  await surface.edit(draftText);
  await surface.click(sendSelector);
  await surface.finish(false, new PromptAdmissionUnknownError({ messageID: surface.attempts[0]?.messageId,
    cause: new Error(JSON.stringify({ code: "engine_v2_preview_not_running" })) }));
  expect(surface.state()).toEqual({ composer: "", failed: [] });
  expect(surface.host.querySelector(retrySelector)).toBeNull();
  const check = [...surface.host.querySelectorAll("button")].find(button => button.textContent === "Check status");
  if (!check) throw new Error("Expected a read-only status check");
  expect(surface.host.querySelector(continueSelector)).toBeNull();
  await act(async () => { check.click(); check.click(); });
  expect(surface.attempts).toHaveLength(1);
});

test("a rate limit keeps the draft and links one explicit retry to the failed turn", async () => {
  const surface = await openSurface(fixtureModel, "pending", undefined, true);
  const events = (name: string) => (globalThis.__openwork?.events(500) ?? []).filter(event => event.name === "analytics." + name);
  const beforeRetry = events("task_turn_retry").length;
  await surface.edit(draftText);
  await surface.click(sendSelector);
  const error = new Error(JSON.stringify({ name: "APIError", data: { statusCode: 429, message: "Too many requests" } }));
  await surface.finish(false, error);
  expect(surface.state()).toEqual({ composer: draftText, failed: [] });
  expect(surface.host.textContent).toContain("Wait a moment");
  expect(surface.attempts).toHaveLength(1);
  expect(events("task_turn_retry")).toHaveLength(beforeRetry);
  const failed = events("task_send_failed").at(-1)?.data;
  expect(failed).toMatchObject({ reason: "rate_limited" });
  const retry = surface.host.querySelector<HTMLButtonElement>(retrySelector);
  if (!retry) throw new Error("Missing retry action");
  await act(async () => { retry.click(); retry.click(); });
  await surface.finish(true);
  expect(surface.attempts.map(draft => draft.text)).toEqual([draftText, draftText]);
  expect(surface.state()).toEqual({ composer: "", failed: [] });
  expect(events("task_turn_retry")).toHaveLength(beforeRetry + 1);
  const accepted = events("task_message_accepted").at(-1)?.data;
  if (!failed || typeof failed !== "object" || !("turn_id" in failed)
    || !accepted || typeof accepted !== "object" || !("turn_id" in accepted)) throw new Error("Missing turn identity");
  expect(accepted.turn_id).not.toBe(failed.turn_id);
  const link = events("task_turn_retry").at(-1)?.data;
  expect(link).toMatchObject({ retry_kind: "draft", turn_id: accepted.turn_id, previous_turn_id: failed.turn_id });
  expect(JSON.stringify(link)).not.toContain(draftText);
  expect(events("task_run_completed").at(-1)?.data).toMatchObject({ turn_id: accepted.turn_id, has_text_output: true });
});

test("a transcript resume links its own error card and a later new message stays separate", async () => {
  const surface = await openSurface(fixtureModel, "pending", undefined, true);
  const retries = () => (globalThis.__openwork?.events(500) ?? []).filter(event => event.name === "analytics.task_turn_retry");
  const count = retries().length;
  const previous = crypto.randomUUID();
  await surface.seedFailedTurn(previous);
  await surface.click('[data-testid="session-error-resume"]');
  await surface.finish(true);
  expect(retries()).toHaveLength(count + 1);
  expect(retries().at(-1)?.data).toMatchObject({ retry_kind: "resume", previous_turn_id: previous });
  await surface.edit(otherText);
  await surface.click(sendSelector);
  await surface.finish(true);
  expect(retries()).toHaveLength(count + 1);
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
