/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { QueryClient as QueryClientType } from "@tanstack/react-query";
import type { DenAuthStore } from "../src/react-app/kernel/den-auth-context";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { STORAGE_BASE_URL } = await import("../src/app/lib/den");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { DEPLOYMENT_FEATURE_STALE_MS, useDeploymentFeature } = await import("../src/react-app/domains/session/status/use-deployment-feature");
const { useDesktopFeature } = await import("../src/react-app/domains/session/status/use-desktop-feature");
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const signedOut: DenAuthStore = { status: "signed_out", user: null, verifiedIdentity: null, error: null, isSignedIn: false, refresh: async () => {} };
let root: Root | null = null;
let host: HTMLDivElement;
let queryClient: QueryClientType;
let restoreFetch = () => {};
let stored: [string, string][];

beforeEach(() => {
  stored = Object.entries(window.localStorage);
  window.localStorage.clear();
  window.localStorage.setItem(STORAGE_BASE_URL, "https://feature-poll.example.test");
  queryClient = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  queryClient.clear();
  restoreFetch();
  host.remove();
  window.localStorage.clear();
  for (const [key, value] of stored) window.localStorage.setItem(key, value);
});

afterAll(async () => {
  if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  else Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

test("signed-out desktop features and the deployment feature share one request, refreshed every five minutes", async () => {
  let featureCalls = 0;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    expect(new URL(String(input)).pathname.endsWith("/v1/features")).toBe(true);
    featureCalls++;
    return Response.json({ features: { inlineQuestionFlow: true, composerPasteLinks: false, remoteDesktopDeviceLogin: true } });
  });
  restoreFetch = () => fetchSpy.mockRestore();
  function Probe() {
    const inlineQuestionFlow = useDesktopFeature("inlineQuestionFlow");
    const pasteLinks = useDesktopFeature("composerPasteLinks");
    const deviceLogin = useDeploymentFeature("remoteDesktopDeviceLogin");
    return <output>{`${inlineQuestionFlow} ${pasteLinks} ${deviceLogin.enabled}`}</output>;
  }
  await act(async () => {
    root?.render(<QueryClientProvider client={queryClient}><DenAuthContext.Provider value={signedOut}><Probe /></DenAuthContext.Provider></QueryClientProvider>);
  });
  const deadline = performance.now() + 2500;
  while (host.textContent !== "true false true" && performance.now() < deadline) await act(async () => { await Bun.sleep(20); });
  expect(host.textContent).toBe("true false true");
  expect(featureCalls).toBe(1);
  const queries = queryClient.getQueryCache().findAll({ queryKey: ["den", "deployment-features"] });
  expect(queries).toHaveLength(1);
  expect(queries[0].observers).toHaveLength(3);
  expect(DEPLOYMENT_FEATURE_STALE_MS).toBe(5 * 60_000);
  for (const observer of queries[0].observers) {
    expect(observer.options.refetchInterval).toBe(DEPLOYMENT_FEATURE_STALE_MS);
    expect(observer.options.staleTime).toBe(DEPLOYMENT_FEATURE_STALE_MS);
  }
});
