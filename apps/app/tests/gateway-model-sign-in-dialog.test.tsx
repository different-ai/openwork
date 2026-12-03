/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import type { GatewayConnectProvider } from "../src/react-app/domains/connections/provider-auth/cloud-provider-config";
import type { GatewayModelSelectionHandle } from "../src/react-app/domains/connections/provider-auth/gateway-model-access";

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
let createRoot: typeof import("react-dom/client")["createRoot"];
let access: typeof import("../src/react-app/domains/connections/provider-auth/gateway-model-access");
let pendingGatewayModelOptions: typeof import("../src/react-app/domains/connections/provider-auth/cloud-provider-config")["pendingGatewayModelOptions"];
let root: Root | null = null;
let host: HTMLDivElement;
let previousAct: unknown;

const credentialSetId = "gcs_01m88mmp6mee19my5q9e2rq8p9";
const vertex: GatewayConnectProvider = {
  cloudProviderId: "ipr_01m88mmp6mee19my5q9e2rq8p9",
  credentialSetId,
  providerId: "ipr_01m88mmp6mee19my5q9e2rq8p9",
  sourceProviderId: "google-vertex",
  name: "Vertex / Team",
  authUrl: null,
  models: [{
    id: "gwm_01m88mmp6mee19my5q9e2rq8p9_01m88mmp6mee19my5q9e2rq8p9", name: "Gemini 4 Carbon",
    config: { id: "gemini-4-carbon" }, upstreamModelId: "gemini-4-carbon", modelGroupId: "grp", modelGroupName: "Gemini",
    credentialSetId, credentialSetName: "Team",
  }],
};

beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  createRoot = (await import("react-dom/client")).createRoot;
  access = await import("../src/react-app/domains/connections/provider-auth/gateway-model-access");
  pendingGatewayModelOptions = (await import("../src/react-app/domains/connections/provider-auth/cloud-provider-config")).pendingGatewayModelOptions;
});
afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });
beforeEach(() => {
  previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
});

const button = (name: string) => [...document.body.querySelectorAll("button")].find((entry) => entry.textContent === name);

test("Vertex sign-in shows the Google Cloud logo, the model, a Google button, and closes once signed in", async () => {
  let finish: (value: boolean) => void = () => {};
  let committed = 0;
  const ref = createRef<GatewayModelSelectionHandle>();
  await act(async () => root?.render(
    <access.GatewayModelAccessProvider providers={[vertex]} scopeKey="ws" selectionRef={ref}
      login={() => new Promise<boolean>((resolve) => { finish = resolve; })}>
      <div />
    </access.GatewayModelAccessProvider>,
  ));
  const [option] = pendingGatewayModelOptions([vertex]);
  await act(async () => { ref.current?.select(option!, () => { committed += 1; }, () => true); });

  const dialog = document.body.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Sign in to Vertex");
  expect(dialog?.textContent).toContain("Gemini 4 Carbon");
  expect(dialog?.textContent).toContain("Sign-in required");
  expect(dialog?.querySelector("img")?.getAttribute("src")).toBe("https://cdn.simpleicons.org/googlecloud");
  expect(dialog?.textContent).not.toContain("Log in");

  await act(async () => { button("Sign in with Google")?.click(); });
  expect(document.body.querySelector('[role="status"]')?.textContent).toBe("Waiting for your browser");
  expect(button("Sign in with Google")?.disabled).toBe(true);

  await act(async () => { finish(true); });
  expect(committed).toBe(1);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

test("an unconfirmed sign-in says so and lets the person sign in again", async () => {
  const ref = createRef<GatewayModelSelectionHandle>();
  await act(async () => root?.render(
    <access.GatewayModelAccessProvider providers={[vertex]} scopeKey="ws" selectionRef={ref} login={async () => false}>
      <div />
    </access.GatewayModelAccessProvider>,
  ));
  const [option] = pendingGatewayModelOptions([vertex]);
  await act(async () => { ref.current?.select(option!, () => {}, () => true); });
  await act(async () => { button("Sign in with Google")?.click(); });
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("Sign-in wasn't confirmed. Sign in again, or cancel.");
  expect(button("Sign in with Google")?.disabled).toBe(false);
});

test("sign-in labels follow the provider's account type", () => {
  expect(access.gatewaySignInLabel({ sourceProviderId: "google-vertex" })).toBe("Sign in with Google");
  expect(access.gatewaySignInLabel({ sourceProviderId: "amazon-bedrock" })).toBe("Sign in with AWS");
  expect(access.gatewaySignInLabel({ sourceProviderId: "litellm" })).toBe("Sign in");
  expect(access.gatewayProviderDisplayName({ name: "Vertex / Team" })).toBe("Vertex");
});
