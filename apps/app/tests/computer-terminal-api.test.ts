import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { computerTerminalsEnabled, terminalApi } from "../src/react-app/domains/devices/computer-terminal-api";
import {
  clearDenSession,
  createDenClient,
  readDenBootstrapConfig,
  readDenSettings,
  setDenBootstrapConfig,
  STORAGE_BASE_URL,
  writeDenSettings,
} from "../src/app/lib/den";
import { markOrgSelectionPending } from "../src/app/lib/den-sign-in-intent";
import type { DesktopFetchInit } from "../src/app/lib/desktop";
import { orgFeaturesQueryKey, readOrgFeatureSnapshot } from "../src/react-app/infra/org-feature-query";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const baseUrl = "https://den.example.test";
const orgId = "org_01j00000000000000000000000";
const authToken = "test-member-session";
const request = { computerId: "device", code: "0".repeat(32), after: 0, action: "open" } as const;
const output = { output: [{ seq: 1, data: "\u001b[31mtest output" }], attached: true };
let ownsDom = false;

beforeEach(() => {
  ownsDom = typeof window === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" });
  writeDenSettings({ baseUrl, authToken, activeOrgId: orgId }, { persistBootstrap: false });
});

afterEach(async () => {
  getReactQueryClient().removeQueries({ queryKey: orgFeaturesQueryKey(orgId), exact: true });
  window.localStorage.clear();
  mock.restore();
  if (ownsDom) await GlobalRegistrator.unregister();
});

test("uses the configured Den, scopes both requests to the member's organization, and keeps the code in JSON", async () => {
  const computers = [{ id: "device", label: "Work computer", platform: "linux" }];
  const transport = spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => Response.json({ computers }))
    .mockImplementationOnce(async () => Response.json(output));

  expect(await terminalApi.list()).toEqual({ computers });
  const signal = new AbortController().signal;
  const input = { ...request, action: "input", data: "test input", extra: "discard" } as const;
  expect(await terminalApi.exchange(input, signal)).toEqual(output);

  const [[listUrl, listInit], [exchangeUrl, exchangeInit]] = transport.mock.calls;
  expect(listUrl).toBe(`${baseUrl}/api/den/v1/computer-terminals`);
  expect(listInit?.method).toBe("GET");
  expect(listInit?.body).toBeUndefined();
  expect(exchangeUrl).toBe(`${baseUrl}/api/den/v1/computer-terminals/client`);
  expect(exchangeInit?.method).toBe("POST");
  expect(JSON.parse(String(exchangeInit?.body))).toEqual({ ...request, action: "input", data: "test input" });
  expect(new Headers(exchangeInit?.headers).get("content-type")).toBe("application/json");
  for (const init of [listInit, exchangeInit]) {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${authToken}`);
    expect(headers.get("x-openwork-org-id")).toBe(orgId);
    expect(headers.get("x-openwork-legacy-org-id")).toBe(orgId);
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(init?.credentials).toBe("omit");
  }
});

test("makes no unauthenticated, unscoped, or insecure request", async () => {
  const transport = spyOn(globalThis, "fetch");
  const save = (baseUrl: string) => writeDenSettings({ baseUrl, authToken, activeOrgId: orgId }, { persistBootstrap: false });
  save("http://127.different.example.test");
  await expect(terminalApi.exchange(request)).rejects.toThrow("HTTPS or loopback");
  save(baseUrl);
  window.localStorage.setItem(STORAGE_BASE_URL, "https://other.example.test");
  await expect(terminalApi.exchange(request)).rejects.toMatchObject({ status: 401 });
  save(baseUrl);
  markOrgSelectionPending(null);
  await expect(terminalApi.list()).rejects.toMatchObject({ status: 401 });
  clearDenSession();
  await expect(terminalApi.list()).rejects.toMatchObject({ status: 401 });
  expect(transport).not.toHaveBeenCalled();
});

test("accepts HTTP on a loopback Den", async () => {
  const local = "http://127.0.0.1:18080";
  writeDenSettings({ baseUrl: local, authToken, activeOrgId: orgId }, { persistBootstrap: false });
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ computers: [] }));
  expect(await terminalApi.list()).toEqual({ computers: [] });
  expect(transport.mock.calls[0]?.[0]).toBe(`${local}/api/den/v1/computer-terminals`);
});

test("uses the configured Desktop API and opts the client POST into cancellable, redirect-free IPC", async () => {
  const previousBootstrap = readDenBootstrapConfig();
  const apiBaseUrl = "https://api.example.test";
  await setDenBootstrapConfig({ baseUrl, apiBaseUrl, requireSignin: true });
  const invokeDesktop = mock(async (_command: string, _url: string, _init: DesktopFetchInit) => ({
    status: 200, statusText: "OK", headers: [["content-type", "application/json"]], body: JSON.stringify(output),
  }));
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop });

  try {
    expect(await terminalApi.exchange(request)).toEqual(output);
    expect(invokeDesktop).toHaveBeenCalledTimes(1);
    const [command, url, init] = invokeDesktop.mock.calls[0];
    expect(command).toBe("__fetch");
    expect(url).toBe(`${apiBaseUrl}/v1/computer-terminals/client`);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      cancellable: true,
      transferId: expect.any(String),
      body: JSON.stringify(request),
    });
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${authToken}`);
    expect(headers.get("x-openwork-org-id")).toBe(orgId);
  } finally {
    Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
    await setDenBootstrapConfig(previousBootstrap);
  }
});

test("never retries HTTP refusals or ambiguous transport failures, and does not expose raw errors", async () => {
  const privateData = "private fixture input";
  const transport = spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => Response.json({ error: privateData, message: privateData }, { status: 410 }))
    .mockRejectedValueOnce(new Error(privateData))
    .mockImplementationOnce(async () => Response.json({ output: [{ seq: privateData }], attached: true }));
  const input = { ...request, action: "input", data: privateData } as const;

  await expect(terminalApi.exchange(input)).rejects.toMatchObject({
    status: 410, code: "computer_terminal_request_failed", message: "Computer terminal request failed (410).",
  });
  expect(transport).toHaveBeenCalledTimes(1);
  await expect(terminalApi.exchange(input)).rejects.toThrow("Could not reach Den for the computer terminal request.");
  expect(transport).toHaveBeenCalledTimes(2);
  await expect(terminalApi.exchange(input)).rejects.toMatchObject({
    status: 502, code: "invalid_terminal_response", message: "Den returned an invalid computer terminal response.",
  });
  expect(transport).toHaveBeenCalledTimes(3);
});

test("honors aborts and discards in-flight output when the active scope changes", async () => {
  const response = Promise.withResolvers<Response>();
  const transport = spyOn(globalThis, "fetch").mockImplementationOnce(() => response.promise);
  await expect(terminalApi.list(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(transport).not.toHaveBeenCalled();

  const pending = terminalApi.exchange(request);
  writeDenSettings({ baseUrl, authToken, activeOrgId: orgId.replace(/0$/, "1") }, { persistBootstrap: false });
  response.resolve(Response.json(output));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(transport).toHaveBeenCalledTimes(1);

  const controller = new AbortController();
  transport.mockImplementationOnce(async (_url, init) => {
    init?.signal?.throwIfAborted();
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  });
  const aborted = terminalApi.exchange(request, controller.signal);
  controller.abort();
  await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
  expect(transport).toHaveBeenCalledTimes(2);
});

test("only enables terminals for a verified feature snapshot matching the current member and org", async () => {
  const queryClient = getReactQueryClient();
  const queryKey = orgFeaturesQueryKey(orgId);
  const features = { computers: true, computerTerminals: true };
  const context = {
    view: "settings",
    organization: { id: orgId, name: "Sample", slug: "sample" },
    currentMember: { id: "member", role: "member", userId: "user", isOwner: false, permissions: [] },
    deploymentCapabilities: { deployment: "self_hosted" },
    capabilities: {},
    features,
  };
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(context));
  const client = createDenClient({ ...readDenSettings(), token: authToken });
  const refresh = () => queryClient.fetchQuery({
    queryKey,
    queryFn: () => readOrgFeatureSnapshot(client, orgId),
    structuralSharing: false,
  });
  queryClient.setQueryData(queryKey, { ...features });
  expect(computerTerminalsEnabled()).toBe(false);
  await refresh();
  expect(computerTerminalsEnabled()).toBe(true);

  writeDenSettings({ baseUrl, activeOrgId: orgId, authToken: "different-member-session" }, { persistBootstrap: false });
  expect(computerTerminalsEnabled()).toBe(false);
  writeDenSettings({ baseUrl, activeOrgId: orgId, authToken }, { persistBootstrap: false });
  transport.mockImplementation(async () => Response.json({ ...context, features: { ...features, computers: false } }));
  await refresh();
  expect(computerTerminalsEnabled()).toBe(false);
});
