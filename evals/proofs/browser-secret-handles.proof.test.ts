import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { browserSecretHandlesWorld } from "../worlds/browser-secret-handles.ts";

const test = spec.world((seed) => browserSecretHandlesWorld(seed), {
  timeout: 600_000,
  resources: {
    surfaces: ["desktop"],
    services: ["den", "mock"],
    nativeReason: "The built-in browser toolbar is only available in the desktop app.",
  },
});

test("a member can browse without a Secrets key in the toolbar", async ({ world, user, agent, probe, step, evidence }) => {
  const size = { testId: "browser-page-size" };
  await step("given a member opens a chat with a built-in browser", async () => {
    await agent.run("session.open", { sessionId: world.session.sessionId });
    if (await probe.has("Not now")) await user.click({ role: "button", label: "Not now" });
    await user.see({ testId: "session-browser-toggle" }, { timeoutMs: 60_000 });
    const toggles = (await probe.dom('[data-testid="session-browser-toggle"]')).elements.length;
    evidence.recordAssertionEvidence("The chat offers a browser", `Browser controls: ${toggles}`, toggles > 0);
    expect(toggles).toBeGreaterThan(0);
    await user.screenshot();
  });

  await step("when the sign-in site opens, the page size menu still works", async () => {
    await agent.run("browser.open_url", { url: world.signInUrl, provider: "builtin" });
    if ((await probe.dom('[data-testid="session-browser-toggle"][data-browser-mode="hidden"]')).elements.length) {
      await user.click({ testId: "session-browser-toggle" });
    }
    await user.see(size, { timeoutMs: 30_000 });
    await user.click(size);
    await user.see({ testId: "browser-page-size-phone" });
    const choices = (await probe.dom('[data-testid^="browser-page-size-"]')).elements.length;
    evidence.recordAssertionEvidence("The page size menu offers multiple layouts", `Layout choices: ${choices}`, choices > 1);
    expect(choices).toBeGreaterThan(1);
    await user.screenshot();
  });

  await step("after: the toolbar has no Secrets key or chat secrets dialog", async () => {
    await user.click(size);
    await user.notSee({ testId: "browser-page-size-phone" });
    await user.see(size);
    const removed = (await probe.dom('[data-testid="browser-secrets-open"], [data-testid="browser-secrets-dialog"], [aria-label="Secrets for this chat"]')).elements.length;
    evidence.recordAssertionEvidence("The browser no longer offers to save chat secrets", `Secrets buttons or dialogs: ${removed}`, removed === 0);
    await user.screenshot();
    expect(removed).toBe(0);
  });
});
