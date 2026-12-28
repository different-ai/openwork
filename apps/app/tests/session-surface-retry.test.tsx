/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { UIMessage } from "ai";
import type { ComposerDraft, ModelRef } from "../src/app/types";
import type { OpenworkSessionHistory } from "../src/app/lib/openwork-server";

GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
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
  setSystemTime();
  globalThis.fetch = originalFetch;
  useComposerStateStore.setState({ sessions: {}, failedDrafts: {}, pendingMessages: {}, queuedDrafts: {} });
});
// React Query reports cache changes on a timer by default, which can fire after act() has returned.
notifyManager.setScheduler(queueMicrotask);
afterAll(() => {
  notifyManager.setScheduler((notify) => setTimeout(notify, 0));
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  GlobalRegistrator.unregister();
});

const draftText = "Retry this message exactly once";
const otherText = "Keep this newer draft";
const retrySelector = '[data-testid="session-error-card"] [data-testid="session-error-resume"]';
const sendSelector = 'button[aria-label="Run task"]';

const fixtureModel: ModelRef = { providerID: "fixture", modelID: "fixture" };

async function openSurface(initialModel = fixtureModel, retired: "pending" | "unavailable" = "pending") {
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
  const render = (archived: boolean, selectedModel = initialModel, shownSession = sessionId) => act(async () => root.render(<MemoryRouter><QueryClientProvider client={queries}>
    <PlatformProvider value={platform}><DenAuthProvider><DesktopConfigProvider><LocalProvider><ShellConfigProvider><TooltipProvider>
    <WorkspaceProvider client={null} workspaceId="workspace_fixture" selectedWorkspaceRoot="/fixture" openworkServerClient={client}>
      <SessionSurface key={shownSession} client={client} workspaceId="workspace_fixture" workspaceRoot="/fixture" sessionId={shownSession} draftScope="fixture-scope"
        isControlTarget={false} archived={archived} opencodeBaseUrl={opencodeBaseUrl} openworkToken={openworkToken}
        developerMode={false} modelLabel="Fixture model" modelPickerOpen={false} selectedModel={selectedModel}
        resolveModelAvailability={(model) => model?.providerID !== DEFAULT_MODEL.providerID ? { status: "available" }
          : retired === "pending" ? { status: "pending" } : { status: "unavailable", reason: "provider_blocked" }}
        onModelClick={noop} onModelPickerOpenChange={noop} onModelChange={noop} onOpenConnect={noop} onDraftChange={noop}
        onSendDraft={(draft) => { attempts.push(draft); const request = Promise.withResolvers<Sent>(); submissions.push(request); return request.promise; }}
        cloudMcpSubmissionState={IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE} attachmentsEnabled attachmentsDisabledReason={null}
        modelVariantLabel="Default" modelVariant={null} onModelVariantChange={noop} agentLabel="Default" selectedAgent={null}
        listAgents={async () => []} onSelectAgent={noop} listCommands={async () => []} recentFiles={[]} searchFiles={async () => []} />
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
  const owner = sessionHistoryIdentity({ draftScope: "fixture-scope", opencodeBaseUrl, runtimeWorkspaceId: "workspace_fixture", sessionId }).owner;
  const waitForFirstSend = () => act(async () => markComposerAutoSend(sessionId, { scopeKey: owner, composer: {
    draft: draftText, plainTextOnly: true, attachments: [], mentions: {}, pasteParts: [], revertMessageId: null,
  } }));
  return { sessionId, waitForFirstSend, host, attempts, edit, click, finish, state, seedFailedTurn, seedRunningJob, render, cachedJobs: () => queries.getQueryData(jobsKey) };
}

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
