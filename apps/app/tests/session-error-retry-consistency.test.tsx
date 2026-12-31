/** @jsxImportSource react */
import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { UIMessage } from "ai";
import { GATEWAY_USAGE_LIMIT_MESSAGE, gatewayUsageLimitResponse, type GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { GATEWAY_QUOTA_ADAPTER, OPENWORK_MODELS_ALLOWANCE_MESSAGE, PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE } from "@openwork/types/den/inference";
import { readGatewayUsageScope } from "../src/app/lib/gateway-usage-scope";
import { rememberManagedGatewayProviders } from "../src/react-app/domains/connections/provider-auth/managed-gateway-registration";
import { rememberVerifiedGatewayBridge } from "../src/react-app/infra/managed-gateway-routes";
import { gatewayUsageNoticeCoverage, gatewayUsageNoticeState } from "../src/react-app/domains/cloud/gateway-usage-state";
import { routeSessionRetry } from "../src/react-app/domains/session/surface/session-retry-routing";
import { interruptedTaskRecoveryPrompt, presentOpencodeSessionError, type OpencodeSessionErrorKind } from "../src/react-app/domains/session/sync/session-error";
import { createSessionErrorUIMessage } from "../src/react-app/domains/session/sync/usechat-adapter";

GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { DenAuthProvider } = await import("../src/react-app/domains/cloud/den-auth-provider");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { MessageList } = await import("../src/components/chat/message-list");
const { GatewayUsageNotice } = await import("../src/react-app/domains/cloud/gateway-usage-panel");
const { SessionErrorCard } = await import("../src/react-app/domains/session/surface/session-error-card");
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const platform = createDefaultPlatform();
const noop = () => {};
let mounted: { root: Root; container: HTMLElement } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});
afterAll(() => {
  queryClient.clear();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  GlobalRegistrator.unregister();
});

async function render(children: ReactNode) {
  if (!mounted) {
    const container = document.createElement("div");
    document.body.append(container);
    mounted = { root: createRoot(container), container };
  }
  const { root, container } = mounted;
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={queryClient}>
    <DenAuthProvider><PlatformProvider value={platform}><TooltipProvider>{children}</TooltipProvider></PlatformProvider></DenAuthProvider>
  </QueryClientProvider></MemoryRouter>));
  return container;
}

const userMessage: UIMessage = { id: "user-1", role: "user", parts: [{ type: "text", text: "Continue my task" }] };

function transcript(messages: UIMessage[], options: {
  readOnly?: boolean; status?: "ready" | "streaming" | "retrying"; onResume?: (prompt: string) => void;
} = {}) {
  return <MessageListProvider workspaceId="workspace_fixture" sessionId="session_fixture"
    readOnly={options.readOnly} showThinking developerMode={false} displaySuggestions={false} providerConnectedCount={0}
    dispatchAction={noop} setPrompt={noop} onRevertToUserMessage={noop} onEditUserMessage={noop}
    onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}} onResumeInterrupted={options.onResume ?? noop}>
    <MessageList messages={[userMessage, ...messages]} status={options.status ?? "ready"} />
  </MessageListProvider>;
}

function named(name: string, message?: string) { return { name, data: { message } }; }
function apiError(statusCode: number, message?: string, responseBody?: string) {
  return { name: "APIError", data: { statusCode, message, responseBody } };
}
function gatewayError(code: string, message: string) {
  return apiError(403, "Provider request rejected", JSON.stringify({ error: { source: "openwork_gateway", code, message } }));
}
const gatewayModel = { providerID: `ipr_${"0".repeat(26)}`, modelID: "gwm_fixture" };
const trustedGatewayBase = `https://gateway.example.invalid/api/v1/providers/${gatewayModel.providerID}`;
function classifyManagedBudget(error: unknown, registered = true) {
  const tokenKey = "openwork.den.authToken";
  const orgKey = "openwork.den.activeOrgId";
  const token = localStorage.getItem(tokenKey);
  const org = localStorage.getItem(orgKey);
  localStorage.setItem(tokenKey, "fixture-token");
  localStorage.setItem(orgKey, "org_fixture");
  const scope = readGatewayUsageScope();
  rememberManagedGatewayProviders(scope, registered ? [{ id: gatewayModel.providerID, source: "openwork_gateway", credentialStatus: "ready", gatewayBaseUrl: trustedGatewayBase }] : []);
  try { return presentOpencodeSessionError(error, undefined, gatewayModel); }
  finally {
    rememberManagedGatewayProviders(scope, []);
    if (token === null) localStorage.removeItem(tokenKey); else localStorage.setItem(tokenKey, token);
    if (org === null) localStorage.removeItem(orgKey); else localStorage.setItem(orgKey, org);
  }
}

const providerBudgetBody = JSON.stringify({ error: {
  code: PROVIDER_BUDGET_ERROR_CODE, message: PROVIDER_BUDGET_ERROR_MESSAGE, source: "openwork_gateway", type: "usage_limit_error", adapter: GATEWAY_QUOTA_ADAPTER, provider_id: gatewayModel.providerID,
} });
const providerBudgetError = { name: "APIError", data: { statusCode: 429, responseBody: providerBudgetBody, metadata: { url: `${trustedGatewayBase}/chat/completions` }, responseHeaders: {
  "x-openwork-error-code": PROVIDER_BUDGET_ERROR_CODE, "x-openwork-usage-state": "blocked", "x-should-retry": "false",
} } };
const fixtures = {
  "aborted": [named("MessageAbortedError"), "status"],
  "provider-timeout": [named("TimeoutError"), "status"],
  "provider-incomplete": ["stream idle timeout", "status"],
  "provider-request-rejected": [apiError(400), "alert", "Change model"],
  "provider-request-too-large": [apiError(413), "alert", "Change model"],
  "provider-payment-required": [apiError(402), "alert", "Change model"],
  "provider-unavailable": [apiError(503), "alert", "Change model"],
  "provider-access-denied": [apiError(403), "alert", "Change model"],
  "provider-credentials": [apiError(401, "api_key_expired"), "alert", "Connect"],
  "rate-limited": [apiError(429), "alert", "Change model"],
  "gateway-usage-limit": [GATEWAY_USAGE_LIMIT_MESSAGE, "alert", "Change model"],
  "provider-budget-exceeded": [providerBudgetError, "alert", "Change model"],
  "conversation-too-long": [named("ContextOverflowError"), "alert", "Change model"],
  "output-invalid": [named("StructuredOutputError"), "alert"],
  "output-limit": [named("MessageOutputLengthError"), "alert"],
  "attachment-unsupported": ["File part media type image/example is not supported", "alert", "Change model"],
  "network-unavailable": [apiError(503, "fetch failed"), "alert"],
  "provider-unreachable": ["connect ECONNREFUSED 192.0.2.10", "alert", "Change model"],
  "provider-connection-dropped": ["socket hang up", "alert"],
  "model-unavailable": ["Model unavailable: fixture", "alert", "Change model"],
  "workspace-unavailable": ["openwork:desktop ECONNREFUSED 127.0.0.1", "alert"],
  "free-model-limit": [apiError(429, "FreeUsageLimitError"), "alert", "Connect"],
  "disk-full": ["ENOSPC", "alert"],
  "database-error": ["SQLITE_IOERR", "alert"],
  "gateway-auth-required": [{ code: "openwork_auth_required" }, "alert", "Connect"],
  "sandbox-trial-ended": [gatewayError("sandbox_trial_ended", "Trial ended"), "alert", "Change model"],
  "gateway-provider-authentication-failed": [gatewayError("provider_authentication_failed", "Ask an admin to replace the credential."), "alert", "Change model"],
  "gateway-provider-permission-denied": [gatewayError("provider_permission_denied", "Ask an admin to review your access."), "alert", "Change model"],
  "gateway-selection-required": [{ code: "gateway_selection_required" }, "alert", "Choose group and credential set"],
  "session-group-assignment": [named("SessionGroupAssignmentError"), "alert"],
  "config-invalid": [named("ConfigInvalidError"), "alert"],
  "generic": ["Your computer went offline before the task finished.", "alert"],
} as const satisfies Record<OpencodeSessionErrorKind, readonly [error: unknown, role: "alert" | "status", action?: string]>;

const selector = '[data-testid="session-error-resume"]';

const partial: UIMessage = {
  id: "reply", role: "assistant", metadata: { opencode: { parentID: userMessage.id } },
  parts: [{ type: "text", text: "First paragraph of the draft" }],
};
const step: UIMessage = {
  ...partial, id: "step",
  parts: [{ type: "dynamic-tool", toolName: "write", toolCallId: "call", state: "output-available", input: {}, output: "private result" }],
};

test("a failed reply keeps the partial answer and continues it only on request", async () => {
  const resumed: string[] = [];
  const error = createSessionErrorUIMessage(partial.id, presentOpencodeSessionError(named("TimeoutError")));
  const host = await render(transcript([partial, error], { onResume: prompt => resumed.push(prompt) }));
  expect(host.textContent).toContain("First paragraph of the draft");
  expect(host.textContent).toContain("The partial reply is still here");
  expect(host.textContent).not.toContain("before a response began");
  expect(resumed).toEqual([]);
  await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click());
  expect(resumed).toHaveLength(1);
  expect(resumed[0]).toContain("continue from the last unfinished point");
  expect(resumed[0]).toContain("do not repeat side effects");
  expect(resumed[0]).not.toContain("First paragraph");
});

test("tool activity takes priority over partial text and asks for verification before resuming", async () => {
  const resumed: string[] = [];
  const error = createSessionErrorUIMessage(partial.id, presentOpencodeSessionError("stream idle timeout"));
  const host = await render(transcript([step, partial, error], { onResume: prompt => resumed.push(prompt) }));
  expect(host.textContent).toContain("First paragraph of the draft");
  expect(host.textContent).toContain("Some actions may have taken effect");
  expect(resumed).toEqual([]);
  await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click());
  expect(resumed).toHaveLength(1);
  expect(resumed[0]).toContain("check the tool results");
  expect(resumed[0]).toContain("ask me before taking that action");
  expect(resumed[0]).toContain("do not repeat side effects");
  expect(resumed[0]).not.toMatch(/private result|First paragraph|user-1/);
});

test("a failure without status uses the linked turn and leaves retry under user control", async () => {
  const resumed: string[] = [];
  const display = presentOpencodeSessionError(named("UnknownError"));
  const messages = [step, createSessionErrorUIMessage(userMessage.id, display)];
  for (const options of [{ readOnly: true }, { status: "retrying" as const }]) {
    const host = await render(transcript(messages, { ...options, onResume: prompt => resumed.push(prompt) }));
    expect(host.querySelector(selector)).toBeNull();
  }
  const host = await render(transcript(messages, { onResume: prompt => resumed.push(prompt) }));
  expect(host.textContent).toContain("Some actions may have taken effect");
  expect(resumed).toEqual([]);
  await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click());
  expect(resumed).toHaveLength(1);
  expect(resumed[0]).toContain("check the tool results");
});

test("recovery ignores unrelated output, hidden reasoning, and protected account failures", async () => {
  const later = { ...userMessage, id: "later" };
  const empty: UIMessage = { ...partial, id: "empty", metadata: { opencode: { parentID: later.id } },
    parts: [{ type: "reasoning", text: "hidden" }, { type: "text", text: "  " }] };
  const unrelated = [step, partial, later, { ...step, id: "late-step" }, empty];
  const cases: [UIMessage[], UIMessage, unknown][] = [
    [unrelated, empty, "stream idle timeout"], [unrelated, partial, named("TimeoutError")],
    [[step], step, apiError(401)], [[step], step, apiError(402)],
  ];
  for (const [messages, reply, cause] of cases) {
    const resumed: string[] = [];
    const display = presentOpencodeSessionError(cause);
    const host = await render(transcript([...messages, createSessionErrorUIMessage(reply.id, display)], { onResume: prompt => resumed.push(prompt) }));
    expect(host.textContent).not.toMatch(/The partial reply is still here|Some actions may have taken effect/);
    await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click());
    expect(resumed).toEqual([interruptedTaskRecoveryPrompt]);
  }
});

for (const [kind, fixture] of Object.entries(fixtures)) {
  test(`${kind} keeps its retry policy, severity, and remediation`, async () => {
    const [error, role, action] = fixture;
    const display = kind === "provider-budget-exceeded" ? classifyManagedBudget(error) : presentOpencodeSessionError(error);
    expect(display.kind).toBe(kind);
    const resendOnly = kind === "provider-request-rejected" || kind === "provider-request-too-large"
      || kind === "session-group-assignment" || kind === "provider-budget-exceeded";
    expect(display.recoveryPrompt).toBe(resendOnly ? null : interruptedTaskRecoveryPrompt);
    const resumed: string[] = [];
    const container = await render(transcript([createSessionErrorUIMessage("turn", display)], { onResume: (prompt) => resumed.push(prompt) }));
    expect(container.querySelector(`[role="${role}"]`)?.textContent).toBe(display.title);
    expect(Boolean(container.querySelector('[data-testid="session-error-interrupted"]'))).toBe(role === "status");
    if (display.description && (role === "alert" || kind === "provider-incomplete")) {
      expect(container.textContent).toContain(display.description);
    }
    const retries = container.querySelectorAll<HTMLButtonElement>(selector);
    if (action) {
      const transient = ["rate-limited", "provider-unavailable", "provider-unreachable"].includes(kind);
      const actions = [...container.querySelectorAll("button")].map((button) => button.textContent).filter((text) => text === action || text === "Retry");
      expect(actions).toEqual(resendOnly ? [action] : transient ? ["Retry", action] : [action, "Retry"]);
    }
    expect(retries).toHaveLength(resendOnly ? 0 : 1);
    await act(async () => retries[0]?.click());
    expect(resumed).toEqual(resendOnly ? [] : [interruptedTaskRecoveryPrompt]);
  });
}

test("native and wrapped request failures explain how to change the next send", async () => {
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  for (const status of [400, 413]) {
    for (const error of [new Error(`Provider request failed with HTTP ${status}: private detail`),
      mapV2SessionError({ response: { status }, message: "private detail" })]) {
      const display = presentOpencodeSessionError(error);
      expect(display.kind).toBe(status === 413 ? "provider-request-too-large" : "provider-request-rejected");
      expect(display.description).toContain(status === 413 ? "chat history" : "Edit");
      const container = await render(transcript([createSessionErrorUIMessage("turn", display)]));
      expect(container.textContent).not.toContain("private detail");
      expect(container.textContent).toContain("Change model");
      expect(container.querySelector(selector)).toBeNull();
    }
    expect(presentOpencodeSessionError({ status, message: "Workspace operation" }).kind).toBe("generic");
  }
});

test("wrapped and native payment failures offer a model switch without exposing provider text", async () => {
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  for (const error of [new Error("Provider request failed with HTTP 402: private detail"),
    mapV2SessionError({ response: { status: 402 }, message: "private detail" })]) {
    const display = presentOpencodeSessionError(error);
    expect(display.kind).toBe("provider-payment-required");
    expect(display.title).toBe("Your model provider requires payment");
    const container = await render(transcript([createSessionErrorUIMessage("turn", display)]));
    expect(container.textContent).toContain("billing");
    expect(container.textContent).not.toContain("private detail");
    expect(container.textContent).toContain("Change model");
    expect(container.textContent).not.toContain("See usage");
  }
  expect(presentOpencodeSessionError({ status: 402, message: "Workspace subscription" }).kind).toBe("generic");
});

test("restored transcript errors can retry, but not while active, historical, or read-only", async () => {
  const legacy = createSessionErrorUIMessage("turn", { ...presentOpencodeSessionError(GATEWAY_USAGE_LIMIT_MESSAGE), recoveryPrompt: null });
  const later: UIMessage = { ...userMessage, id: "user-2" };
  const container = await render(transcript([legacy]));
  expect(container.querySelector(selector)).not.toBeNull();
  const notice: UIMessage = { id: "notice-1", role: "system", parts: [{ type: "text", text: "Background task updated",
    providerMetadata: { opencode: { backgroundShell: { shellId: "sh_fixture", command: "echo ready", outcome: "finished", exit: 0 } } } }] };
  await render(transcript([legacy, notice]));
  expect(container.textContent).toContain("Background task finished");
  expect(container.querySelector(selector)).not.toBeNull();
  for (const view of [transcript([legacy], { status: "streaming" }), transcript([legacy], { status: "retrying" }), transcript([legacy], { readOnly: true }), transcript([legacy, later])]) {
    await render(view);
    expect(container.querySelector(selector)).toBeNull();
  }
});

test("an unsent-message card retries its saved send and still offers remediation", async () => {
  let retries = 0;
  let pickerOpened = false;
  let dismissed = 0;
  const card = (onRetry?: () => void) => <SessionErrorCard error={{ message: "gateway_selection_required" }} developerMode={false}
    onDismiss={() => { dismissed++; }} onRetry={onRetry} dispatchAction={noop} onOpenModelPicker={() => { pickerOpened = true; }} />;
  const container = await render(card(() => { retries++; }));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Choose a Gateway model group and credential set");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="session-error-gateway-selection"]')?.click());
  expect(pickerOpened).toBe(true);
  expect(dismissed).toBe(0);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Retry sending"]')?.click());
  expect(retries).toBe(1);
  await render(card());
  expect(container.querySelector(selector)).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="session-error-gateway-selection"]')?.click());
  expect(dismissed).toBe(1);
});

for (const [error, notice] of [
  [named("APIError", OPENWORK_MODELS_ALLOWANCE_MESSAGE), '[data-kind="models_allowance"]'],
  [{ code: "anonymous_limit_exceeded" }, '[data-kind="free_auto"]'],
  [{ code: "free_auto_busy" }, '[data-testid="auto-access-wall"]'],
] as const) {
  test(`${notice} exposes Retry only for an actionable failed turn`, async () => {
    const message = createSessionErrorUIMessage("turn", presentOpencodeSessionError(error));
    const resumed: string[] = [];
    const container = await render(transcript([message], { onResume: (prompt) => resumed.push(prompt) }));
    const button = container.querySelector<HTMLButtonElement>(`${notice} ${selector}`);
    expect(button).not.toBeNull();
    await act(async () => button?.click());
    expect(resumed).toEqual([interruptedTaskRecoveryPrompt]);
    await render(transcript([message], { readOnly: true }));
    expect(container.querySelector(notice)?.querySelector(selector)).toBeNull();
  });
}

test("legacy gateway selection copy gets remediation even when metadata says generic", async () => {
  const baseline = presentOpencodeSessionError("A task stopped.");
  const failure = createSessionErrorUIMessage("turn", { ...baseline, title: "HTTP 409: gateway_selection_required" });
  const container = await render(transcript([failure]));
  expect(container.querySelector('[data-testid="session-error-gateway-selection"]')?.textContent).toBe("Choose group and credential set");
  expect(container.querySelector(selector)).not.toBeNull();
});

test("permanent Auto walls never receive the generic retry prompt", async () => {
  const cases = [
    "desktop_update_required", "managed_models_disabled_for_dpa", "admin_disabled", "free_not_enrolled", "free_not_offered",
    "desktop_app_required", "free_sandbox_ended", "free_disabled", "inference_disabled", "not_eligible", "member_free_policy_denied",
  ];
  for (const code of cases) {
    const oldPresentation = { ...presentOpencodeSessionError({ code: "free_auto_busy" }), autoAccessWall: { state: "unavailable" as const, code } };
    const container = await render(transcript([createSessionErrorUIMessage("turn", oldPresentation)]));
    expect(container.querySelector('[data-testid="auto-access-wall"]')).not.toBeNull();
    expect(container.querySelector(selector)).toBeNull();
  }
});

test("raising a Gateway limit moves the only Retry from the notice back to the failed turn", async () => {
  const blocked: GatewayUsageStatus = {
    state: "blocked", organizationId: "org_fixture", memberId: "member_fixture", serverTime: new Date().toISOString(),
    coverage: { complete: true, unpricedRequests: 0 },
    buckets: [{ id: "daily", policyId: "daily", policyName: "Daily limit", timeframe: "day", hardLimit: true,
      usedMicroUsd: 1_000_000, baseAllowanceMicroUsd: 1_000_000, allowanceMicroUsd: 1_000_000, extensionMicroUsd: 0,
      remainingMicroUsd: 0, resetAt: new Date(Date.now() + 3600_000).toISOString(),
      allowRequestReset: true, canRequestReset: true, resetRequestStatus: null }],
  };
  const reply = gatewayUsageLimitResponse(blocked);
  if (!reply) throw new Error("Expected the blocked fixture to return a 429");
  const presentation = presentOpencodeSessionError({ name: "APIError", data: {
    statusCode: 429, responseHeaders: Object.fromEntries(reply.headers), responseBody: await reply.text(),
  } });
  expect(presentation.gatewayUsage).toBeDefined();
  const failure = createSessionErrorUIMessage("turn", presentation);
  const resumed: string[] = [];
  const onResume = (prompt: string) => { resumed.push(prompt); };
  const onRetry = () => onResume(interruptedTaskRecoveryPrompt);
  const view = (status: GatewayUsageStatus, options: { stale?: boolean; gatewaySelected?: boolean } = {}) => {
    const notice = gatewayUsageNoticeState({ gatewaySelected: options.gatewaySelected ?? true, status });
    const route = routeSessionRetry({ gatewayCovers: gatewayUsageNoticeCoverage(notice, status), transcript: { presentation } });
    return <>{transcript(route.hideTranscriptError ? [] : [failure], { onResume })}
      {notice && <GatewayUsageNotice state={notice} status={status} stale={options.stale ?? false} sessionId="session_fixture"
        messageSaved={route.hideTranscriptError} onRetry={route.owner === "gateway-transcript" ? onRetry : undefined} />}</>;
  };
  const container = await render(view(blocked, { stale: true }));
  expect(container.querySelectorAll(selector)).toHaveLength(1);
  const noticeButtons = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="gateway-usage-notice"] button')];
  expect(noticeButtons.map((button) => button.textContent)).toContain("Use another model");
  expect(noticeButtons.at(-1)?.textContent).toBe("Retry");
  expect(noticeButtons.at(-1)?.title).toBe("Retry task");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>(selector)?.click());

  const pending: GatewayUsageStatus = { ...blocked, buckets: blocked.buckets.map((bucket) => ({ ...bucket, canRequestReset: false, resetRequestStatus: "pending" })) };
  await render(view(pending));
  expect(container.querySelector('[data-testid="gateway-usage-notice"]')?.querySelector(selector)).not.toBeNull();

  const raised: GatewayUsageStatus = { ...blocked, state: "within_limit", buckets: blocked.buckets.map((bucket) => ({ ...bucket, allowanceMicroUsd: 2_000_000, remainingMicroUsd: 1_000_000 })) };
  const direct = { presentation, available: true };
  expect(routeSessionRetry({ gatewayCovers: gatewayUsageNoticeCoverage("blocked", blocked), transcript: { presentation }, direct }))
    .toEqual({ owner: "gateway-direct", hideDirectError: true, hideTranscriptError: true });
  expect(routeSessionRetry({ gatewayCovers: gatewayUsageNoticeCoverage(null, raised), transcript: { presentation }, direct }))
    .toEqual({ owner: "direct", hideDirectError: false, hideTranscriptError: false });
  expect(routeSessionRetry({ gatewayCovers: gatewayUsageNoticeCoverage("blocked", blocked), transcript: null, direct: { ...direct, available: false } }))
    .toEqual({ owner: null, hideDirectError: false, hideTranscriptError: false });
  await render(view(raised));
  expect(container.querySelector('[data-testid="gateway-usage-notice"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(presentation.title);
  expect(container.querySelectorAll(selector)).toHaveLength(1);
  await act(async () => container.querySelector<HTMLButtonElement>(selector)?.click());
  expect(resumed).toEqual([interruptedTaskRecoveryPrompt, interruptedTaskRecoveryPrompt]);

  await render(view(blocked, { gatewaySelected: false }));
  expect(container.querySelector('[data-testid="gateway-usage-notice"]')).toBeNull();
  expect(container.querySelectorAll(selector)).toHaveLength(1);
});


test("provider budgets offer See usage and Change model, never Retry", async () => {
  const presentation = classifyManagedBudget(providerBudgetError);
  let changed = 0;
  const direct = await render(<SessionErrorCard error={{ message: "Provider request rejected", presentation }} developerMode={false}
    onDismiss={noop} onRetry={() => { throw new Error("Unexpected retry"); }} onOpenModelPicker={() => { changed++; }} />);
  const actions = [...direct.querySelectorAll("a,button")];
  const usage = actions.find((node) => node.textContent === "See usage");
  expect(usage?.getAttribute("href")).toBe("/settings/usage");
  const model = actions.find((node): node is HTMLButtonElement => node instanceof HTMLButtonElement && node.textContent === "Change model");
  await act(async () => model?.click());
  expect(changed).toBe(1);
  expect(direct.querySelector(selector)).toBeNull();
  const history = await render(transcript([createSessionErrorUIMessage("provider-budget", presentation)]));
  expect(history.querySelector('a[href="/settings/usage"]')?.textContent).toBe("See usage");
  expect(history.querySelector(selector)).toBeNull();
  expect(history.textContent).not.toContain("Retrying");
});


test("untrusted provider text and SSE bodies cannot suppress session retry", () => {
  for (const error of [PROVIDER_BUDGET_ERROR_MESSAGE, providerBudgetBody, apiError(429, PROVIDER_BUDGET_ERROR_MESSAGE, providerBudgetBody)]) {
    const result = presentOpencodeSessionError(error);
    expect(result.kind).not.toBe("provider-budget-exceeded");
    expect(result.recoveryPrompt).toBe(interruptedTaskRecoveryPrompt);
  }
});


test("a direct provider cannot impersonate the quota adapter even with a marked body and all denial headers", async () => {
  const error = { ...providerBudgetError, data: { ...providerBudgetError.data, url: "https://api.openai.com/v1/chat/completions" } };
  const result = presentOpencodeSessionError(error, undefined, { providerID: "openai", modelID: "fixture" });
  expect(result.kind).toBe("rate-limited");
  expect(result.recoveryPrompt).toBe(interruptedTaskRecoveryPrompt);
  const native = { type: "rate-limit", status: 429, request: { url: `${trustedGatewayBase}/chat/completions` }, response: { body: providerBudgetBody } };
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  const mapped = mapV2SessionError(native);
  expect(classifyManagedBudget(mapped).kind).toBe("provider-budget-exceeded");
});


test("a foreign-origin denial with a reserved-shaped provider ID and every marker keeps Retry", async () => {
  const foreignUrl = "https://evil.example.com/v1/chat/completions";
  const error = { ...providerBudgetError, data: { ...providerBudgetError.data, providerID: gatewayModel.providerID, url: foreignUrl } };
  const result = classifyManagedBudget(error);
  expect(result.kind).toBe("rate-limited");
  expect(result.recoveryPrompt).toBe(interruptedTaskRecoveryPrompt);
  const trustedUrl = `${trustedGatewayBase}/chat/completions`;
  expect(classifyManagedBudget({ ...error, data: { ...error.data, url: trustedUrl } }).kind).toBe("provider-budget-exceeded");
  expect(classifyManagedBudget(providerBudgetError, false).kind).toBe("rate-limited");
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  const mapped = mapV2SessionError({ status: 429, response: { body: providerBudgetBody, url: foreignUrl } });
  expect(classifyManagedBudget(mapped).recoveryPrompt).toBe(interruptedTaskRecoveryPrompt);
});


test("a verified V2 bridge never makes conflicting native transport evidence trusted", () => {
  const route = new URL(`http://127.0.0.1:49217/api/v1/providers/${gatewayModel.providerID}`);
  const requestUrl = `${route.href}/chat/completions`;
  const tokenKey = "openwork.den.authToken";
  const orgKey = "openwork.den.activeOrgId";
  const token = localStorage.getItem(tokenKey);
  const org = localStorage.getItem(orgKey);
  localStorage.setItem(tokenKey, "fixture-token");
  localStorage.setItem(orgKey, "org_fixture");
  const scope = readGatewayUsageScope();
  rememberManagedGatewayProviders(scope, [{ id: gatewayModel.providerID, source: "openwork_gateway", credentialStatus: "ready", gatewayBaseUrl: trustedGatewayBase }]);
  const classify = (error: unknown) => presentOpencodeSessionError(error, undefined, gatewayModel).kind;
  try {
    const missing = apiError(429, "Provider request rejected", providerBudgetBody);
    expect(classify(missing)).toBe("rate-limited");
    rememberVerifiedGatewayBridge(missing, { scope, route, requestUrl });
    expect(classify(missing)).toBe("provider-budget-exceeded");
    for (const metadata of [
      { url: requestUrl.replace(":49217/", ":49218/") },
      { url: requestUrl.replace("/chat/completions", "/responses") },
      { origin: new URL(trustedGatewayBase).origin },
    ]) {
      const conflicting = { ...missing, data: { ...missing.data, metadata } };
      rememberVerifiedGatewayBridge(conflicting, { scope, route, requestUrl });
      expect(classify(conflicting)).toBe("rate-limited");
    }
    localStorage.setItem(tokenKey, "rotated-fixture-token");
    expect(classify(missing)).toBe("rate-limited");
    localStorage.removeItem(tokenKey);
    expect(classify(missing)).toBe("rate-limited");
  } finally {
    if (token === null) localStorage.removeItem(tokenKey); else localStorage.setItem(tokenKey, token);
    if (org === null) localStorage.removeItem(orgKey); else localStorage.setItem(orgKey, org);
  }
});

test("V2 rejects a foreign request URL even without a response URL", async () => {
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  const mapped = mapV2SessionError({ status: 429, request: { url: "https://evil.example.com/v1/chat/completions" },
    responseHeaders: providerBudgetError.data.responseHeaders, response: { body: providerBudgetBody } });
  const result = classifyManagedBudget(mapped);
  expect(result.kind).toBe("rate-limited");
  expect(result.recoveryPrompt).toBe(interruptedTaskRecoveryPrompt);
});

test("V2 rejects conflicting request and response evidence in either order", async () => {
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  const gatewayUrl = `${trustedGatewayBase}/chat/completions`;
  const foreignUrl = "https://evil.example.com/v1/chat/completions";
  for (const [requestUrl, responseUrl] of [[gatewayUrl, foreignUrl], [foreignUrl, gatewayUrl]]) {
    const mapped = mapV2SessionError({ status: 429, data: { request: { url: requestUrl }, response: { url: responseUrl, body: providerBudgetBody } },
      url: gatewayUrl });
    expect(classifyManagedBudget(mapped).kind).toBe("rate-limited");
    expect(classifyManagedBudget(mapped).recoveryPrompt).toBe(interruptedTaskRecoveryPrompt);
  }
  for (const conflicting of [{ responseUrl: foreignUrl }, { requestUrl: foreignUrl }, { origin: new URL(foreignUrl).origin }, { responseUrl: `${trustedGatewayBase}/../other/chat/completions` }]) {
    const mapped = mapV2SessionError({ status: 429, request: { url: gatewayUrl }, responseBody: providerBudgetBody, ...conflicting });
    expect(classifyManagedBudget(mapped).kind).toBe("rate-limited");
  }
});

test("a verified managed Gateway denial requires transport evidence in V1 and V2", async () => {
  const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter");
  const gatewayUrl = `${trustedGatewayBase}/chat/completions`;
  const native = { status: 429, response: { body: providerBudgetBody } };
  expect(classifyManagedBudget(providerBudgetError).kind).toBe("provider-budget-exceeded");
  expect(classifyManagedBudget(mapV2SessionError({ ...native, request: { url: gatewayUrl }, responseUrl: gatewayUrl })).kind).toBe("provider-budget-exceeded");
  expect(classifyManagedBudget(mapV2SessionError(native)).kind).toBe("rate-limited");
  expect(classifyManagedBudget({ ...providerBudgetError, data: { ...providerBudgetError.data, metadata: {} } }).kind).toBe("rate-limited");
});

test("personal key, billing and model failures offer a test and a model switch without resending", async () => {
  const { ProviderTestContext } = await import("../src/components/chat/task-recovery");
  let opened = 0;
  for (const code of [401, 402, 403]) {
    const display = presentOpencodeSessionError(apiError(code, "Provider refused"));
    const container = await render(<ProviderTestContext.Provider value={() => { opened++; }}>
      {transcript([createSessionErrorUIMessage("turn", display)], { onResume: () => { throw new Error("Unexpected retry"); } })}
    </ProviderTestContext.Provider>);
    expect(container.textContent).toContain("Test connection");
    expect(container.textContent).toContain("Change model");
    expect(container.querySelector(selector)).toBeNull();
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Test connection")?.click());
  }
  expect(opened).toBe(3);
});
