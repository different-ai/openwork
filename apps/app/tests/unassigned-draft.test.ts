import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect, test } from "bun:test";
import { act, createElement } from "react";
import { useUnassignedDraftKey } from "../src/react-app/domains/session/chat/unassigned-draft";

test("a pending draft stays in this login without exposing its credential to composer keys", async () => {
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const ownsDom = typeof window === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  const root = createRoot(container);
  function Owner({ token, org, user }: { token: string; org: string; user: string }) {
    return useUnassignedDraftKey({ authToken: token, baseUrl: "https://example.test", activeOrgId: org, apiBaseUrl: "https://api.example.test" }, user);
  }
  async function render(token = "fixture-credential", org = "organization", user = "first") {
    await act(async () => root.render(createElement(Owner, { token, org, user })));
    return container.textContent;
  }
  try {
    const first = await render();
    expect(first).toBeTruthy();
    expect(first).not.toContain("fixture-credential");
    expect(await render()).toBe(first);
    const second = await render("another-credential");
    expect(second).not.toBe(first);
    const otherOrg = await render("another-credential", "another-organization");
    expect(otherOrg).not.toBe(second);
    expect(await render("another-credential", "another-organization", "second")).not.toBe(otherOrg);
    expect(await render()).not.toBe(first);
  } finally {
    await act(async () => root.unmount());
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    if (ownsDom) await GlobalRegistrator.unregister();
  }
});
