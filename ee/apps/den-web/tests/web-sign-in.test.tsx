import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { PENDING_ORG_INVITATION_STORAGE_KEY, PENDING_WORKSPACE_CLAIM_STORAGE_KEY } from "../app/(den)/_lib/den-org";
import { resetRuntimeConfig } from "../app/(den)/_lib/runtime-config";
import { SETUP_CONTINUATION_KEY } from "../app/(den)/_lib/setup-continuation";

const ownsDom = !GlobalRegistrator.isRegistered;
const actMode = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "https://dashboard.example.test/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actMode);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const returnUrl = "https://web.example.test/";
async function withWebSignIn(storage: Record<string, string>, check: (screen: {
  container: HTMLElement; requests: unknown[]; routes: string[]; click: (label: string) => Promise<void>;
}) => Promise<void>) {
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
  const { DenFlowProvider } = await import("../app/(den)/_providers/den-flow-provider");
  const { AuthScreen } = await import("../app/(den)/_components/auth-screen");
  const requests: unknown[] = [];
  const routes: string[] = [];
  const router = { bfcacheId: "test", replace(path: string) { routes.push(path); }, push() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
  const oldLocation = window.location.href;
  window.history.replaceState(null, "", `/?webAuth=1&prompt=select_account&webAuthReturn=${encodeURIComponent(returnUrl)}`);
  for (const [key, value] of Object.entries(storage)) window.sessionStorage.setItem(key, value);
  resetRuntimeConfig();
  const network = spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = new URL(String(url), window.location.origin).pathname;
    if (path === "/api/runtime-config") return Response.json({ orgMode: "multi_org" });
    if (path.endsWith("/v1/me")) return Response.json({ user: { id: "member", email: "member@example.test" } });
    if (path === "/api/auth/desktop-handoff") {
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length === 1) return Response.json({ message: "upstream failure" }, { status: 503 });
      return Response.json({ error: "confirmation_required", returnHost: "web.example.test", organizationName: "Workspace" }, { status: 409 });
    }
    requests.push(path);
    throw new Error(`Unexpected request to ${path}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === label);
    if (!button) throw new Error(`Missing ${label}: ${container.textContent}`);
    await act(async () => button.click());
  };
  try {
    await act(async () => root.render(
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/">
          <DenFlowProvider><AuthScreen /></DenFlowProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    ));
    expect(container.textContent).toContain("You’re signed in as member@example.test.");
    expect(container.querySelector('[aria-label="Setup progress"]')).toBeNull();
    expect(requests).toEqual([]);
    expect(routes).toEqual([]);
    await check({ container, requests, routes, click });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    network.mockRestore();
    resetRuntimeConfig();
    window.history.replaceState(null, "", oldLocation);
    for (const key of Object.keys(storage)) window.sessionStorage.removeItem(key);
  }
}

test("an explicit Web sign-in waits for the selected account and retries once without resuming desktop", async () => {
  const desktop = JSON.stringify({ userId: "member", desktopScheme: "openwork", setup: null, at: Date.now() });
  await withWebSignIn({ [SETUP_CONTINUATION_KEY]: desktop }, async ({ container, requests, routes, click }) => {
    await click("Continue");
    expect(requests).toEqual([{ returnUrl }]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Please try again.");
    expect(container.querySelector("input")).toBeNull();
    await click("Try again");
    expect(requests).toEqual([{ returnUrl }, { returnUrl }]);
    expect(container.textContent).toContain("Sign in to web.example.test?");
    expect(window.sessionStorage.getItem(SETUP_CONTINUATION_KEY)).toBe(desktop);
    expect(routes).toEqual([]);
  });
});

test.each([
  [PENDING_ORG_INVITATION_STORAGE_KEY, "/join-org?invite=pending"],
  [PENDING_WORKSPACE_CLAIM_STORAGE_KEY, "/workspace-claim?token=pending"],
])("Web sign-in resumes %s only after account confirmation", async (key, target) => {
  await withWebSignIn({ [key]: "pending" }, async ({ requests, routes, click }) => {
    await click("Continue");
    expect(routes).toEqual([target]);
    expect(requests).toEqual([]);
  });
});
