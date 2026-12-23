import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { fileURLToPath } from "node:url";
import { MemoryRouter } from "react-router";
import * as den from "../src/app/lib/den";
import * as desktop from "../src/app/lib/desktop";
import { composeDiagnosticsBundleJson } from "../src/app/lib/diagnostics-bundle";
import { readOpenworkServerSettings } from "../src/app/lib/openwork-server";
import { resolveControlPlaneDisplay } from "../src/react-app/domains/settings/cloud/control-plane-display";
import { CloudSessionProvider } from "../src/react-app/domains/settings/cloud/cloud-session-provider";
import { useDenSession } from "../src/react-app/domains/settings/cloud/use-den-session";
import { CloudAccountView } from "../src/react-app/domains/settings/pages/cloud-account-view";

const hosted = den.HOSTED_DEFAULT_DEN_BASE_URL;
const selfHosted = "https://openwork.example.com";
let signedIn = false;

mock.module("../src/react-app/domains/cloud/den-auth-provider", () => ({
  useDenAuth: () => ({ isSignedIn: signedIn, user: null }),
}));
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  useOrgRestrictions: () => ({ allowControlSettings: false }),
}));

function distribution(flavor: "public" | "enterprise") {
  return { flavor, appName: "OpenWork", appIdentifier: "com.example.openwork", protocolScheme: "openwork", requireActivation: false, requireSignin: false };
}

function Account() {
  const session = useDenSession({ developerMode: false, openLink: () => {} });
  return createElement(CloudAccountView, { developerMode: false, session });
}

let host: HTMLDivElement;
let root: Root;
let ownedDom: boolean;
let previousAct: unknown;

beforeEach(async () => {
  ownedDom = !GlobalRegistrator.isRegistered;
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
  previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  mock.restore();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

test("display distinguishes hosted, self-hosted and custom Enterprise branding", () => {
  expect(resolveControlPlaneDisplay({ baseUrl: hosted, distributionFlavor: "public", brandAppName: "Custom" })).toEqual({
    origin: hosted, host: "app.openworklabs.com", isHosted: true, serviceName: "OpenWork Cloud", deploymentLabel: "Hosted",
  });
  expect(resolveControlPlaneDisplay({ baseUrl: `${selfHosted}/api/den`, distributionFlavor: "public" })).toEqual({
    origin: selfHosted, host: "openwork.example.com", isHosted: false, serviceName: "openwork.example.com", deploymentLabel: "Self-hosted",
  });
  expect(resolveControlPlaneDisplay({ baseUrl: selfHosted, distributionFlavor: "enterprise", brandAppName: " OpenWork " }).serviceName).toBe("OpenWork Enterprise");
  expect(resolveControlPlaneDisplay({ baseUrl: selfHosted, distributionFlavor: "enterprise", brandAppName: " Custom " })).toMatchObject({
    serviceName: "Custom", deploymentLabel: "Enterprise",
  });
});

test("a custom build default is still shown as a custom server", async () => {
  const child = Bun.spawn([process.execPath, "--eval", `
    import { DEFAULT_DEN_BASE_URL, HOSTED_DEFAULT_DEN_BASE_URL } from './src/app/lib/den';
    import { displayCustomControlPlaneUrl } from './src/react-app/domains/settings/cloud/control-plane-url';
    process.stdout.write(JSON.stringify([DEFAULT_DEN_BASE_URL, displayCustomControlPlaneUrl(DEFAULT_DEN_BASE_URL), displayCustomControlPlaneUrl(HOSTED_DEFAULT_DEN_BASE_URL)]));
  `], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: { ...process.env, VITE_DEN_BASE_URL: selfHosted }, stdout: "pipe", stderr: "pipe" });
  const [code, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(code, error).toBe(0);
  expect(JSON.parse(output)).toEqual([selfHosted, selfHosted, hosted]);
});

const emptyOrgList = { orgs: [], activeOrgId: null, activeOrgSlug: null, defaultOrgId: null };

async function renderAccount(flavor: "public" | "enterprise", baseUrl: string, session: boolean,
  listOrgs: den.DenClient["listOrgs"] = async () => emptyOrgList,
) {
  signedIn = session;
  spyOn(den, "readDenSettings").mockReturnValue({ baseUrl, authToken: signedIn ? "fixture-session-token" : null });
  spyOn(den, "writeDenSettings").mockImplementation(() => {});
  const originalClient = den.createDenClient;
  spyOn(den, "createDenClient").mockImplementation(options => ({
    ...originalClient(options),
    getSession: async () => ({ id: "fixture-member", email: "member@example.com", name: null }),
    listOrgs,
  }));
  spyOn(desktop, "readDesktopDistributionInfo").mockReturnValue(distribution(flavor));
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(CloudSessionProvider, { children: createElement(Account) }))));
  return host.querySelector('[data-testid="cloud-account-server-host"]');
}

test("hosted Account keeps hosted branding and shows its server when signed out", async () => {
  const server = await renderAccount("public", hosted, false);
  expect(server?.textContent).toBe("app.openworklabs.com");
  expect(server?.getAttribute("title")).toBe(hosted);
  expect(host.textContent).toContain("OpenWork Cloud");
});

test("restricted Enterprise Account shows the server and warns when no organization is selected", async () => {
  const server = await renderAccount("enterprise", selfHosted, true);
  expect(server?.textContent).toBe("openwork.example.com");
  expect(server?.getAttribute("title")).toBe(selfHosted);
  expect(host.textContent).toContain("OpenWork Enterprise");
  expect(host.textContent).toContain("Open dashboard");
  expect(host.textContent).toContain("No organization");
  expect(host.textContent).not.toContain("Connected");
  expect(host.textContent).not.toContain("OpenWork Cloud");
});

test("Account waits for the first org result and shows org errors instead of No organization", async () => {
  const pending = Promise.withResolvers<typeof emptyOrgList>();
  const listOrgs = mock(() => pending.promise);
  await renderAccount("enterprise", selfHosted, true, listOrgs);
  expect(listOrgs).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Checking");
  expect(host.textContent).not.toContain("No organization");
  await act(async () => pending.resolve(emptyOrgList));
  expect(host.textContent).toContain("No organization");
  listOrgs.mockImplementation(async () => { throw new Error("Organization lookup failed"); });
  const refresh = [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === "Refresh");
  expect(refresh).toBeDefined();
  await act(async () => refresh?.click());
  expect(host.textContent).toContain("Needs attention");
  expect(host.textContent).toContain("Organization lookup failed");
  expect(host.textContent).not.toMatch(/\bNo organization\b/);
});

test("signed-out Enterprise Account shows its workspace server without hosted copy", async () => {
  spyOn(den, "readDenBootstrapConfig").mockReturnValue({
    baseUrl: selfHosted, apiBaseUrl: selfHosted, requireSignin: true, brandAppName: "Ignored bootstrap brand", source: "file",
  });
  const server = await renderAccount("enterprise", selfHosted, false);
  expect(server?.textContent).toBe("openwork.example.com");
  expect(host.textContent).toContain("Sign in to openwork.example.com");
  expect(host.textContent).not.toContain("Ignored bootstrap brand");
  expect(host.textContent).not.toContain("OpenWork Cloud");
});

function diagnostics() {
  return composeDiagnosticsBundleJson({
    capturedAt: "2026-01-01T00:00:00.000Z", desktopRuntime: true, appInfo: null, engineInfo: null,
    openworkServerSettings: readOpenworkServerSettings(), hostInfo: null, developerLogs: [], perfLogs: [],
  });
}

test("diagnostics include only non-secret control plane metadata", () => {
  spyOn(den, "readDenBootstrapConfig").mockReturnValue({
    baseUrl: "https://user:fixture-password@openwork.example.com?grant=fixture-grant",
    apiBaseUrl: "https://api.openwork.example.com/api/den?token=fixture-api-token#fragment",
    requireSignin: true,
    source: "file",
    brandAppName: "Custom",
    enterpriseActivation: { activatedAt: "2026-01-01T00:00:00.000Z", denBaseUrl: selfHosted },
  });
  spyOn(den, "readDenSettings").mockReturnValue({ baseUrl: selfHosted, authToken: "fixture-session-token" });
  spyOn(desktop, "readDesktopDistributionInfo").mockReturnValue(distribution("enterprise"));
  const json = diagnostics();
  expect(JSON.parse(json).controlPlane).toEqual({
    baseUrl: selfHosted, apiBaseUrl: "https://api.openwork.example.com/api/den", isHosted: false,
    source: "file", distributionFlavor: "enterprise", enterpriseActivated: true,
  });
  expect(json).not.toMatch(/fixture-(password|grant|api-token|session-token)|Custom/);
});


test("malformed bootstrap URLs do not prevent copying diagnostics", () => {
  spyOn(den, "readDenBootstrapConfig").mockReturnValue({
    baseUrl: "not a URL", apiBaseUrl: "file:///private", requireSignin: true, source: "file",
  });
  expect(JSON.parse(diagnostics()).controlPlane).toMatchObject({ baseUrl: null, apiBaseUrl: null, isHosted: false });
});
