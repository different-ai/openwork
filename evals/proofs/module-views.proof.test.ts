import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleViews } from "../worlds/module-views.ts";

const test = spec.world(moduleViews, { timeout: 150_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("the Library launches only an approved view after a separate review and sends no workspace data", async ({ world, agent, user, probe, step }) => {
  const inbox = { role: "button", label: "Support inbox" } as const;
  await step("install Library launchers as an ordinary client module", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await world.propose("workbench");
    await user.click({ role: "button", label: "Allow module" });
    await agent.run("library.open");
    await user.see(inbox);
    await user.click({ role: "button", label: "Computer pool" });
    await user.see({ text: /This app is unavailable/ });
    await user.screenshot();
  });
  await step("review the resolved address and decline the first request", async () => {
    await user.click(inbox);
    await user.see({ text: world.url });
    await user.screenshot();
    await user.click({ role: "button", label: "Cancel" });
    expect(world.requests).toEqual([]);
  });
  await step("open the app and remove only the new section", async () => {
    await user.click(inbox);
    await user.see({ text: world.url });
    await user.click({ text: "Open app" });
    await probe.eventually(async () => world.requests, { within: 8_000, label: "the inbox opens its own sign-in page",
      until: value => value.some(item => item.url === "/launcher.mjs") });
    expect(world.requests.filter(item => item.url === "/inbox")).toEqual([{ url: "/inbox", hasCredentials: false }]);
    expect(world.requests.some(item => item.hasCredentials || item.url?.startsWith("/v1/"))).toBe(false);
    await agent.run("modules.discard");
    await user.notSee(inbox);
    await user.screenshot();
  });
});
