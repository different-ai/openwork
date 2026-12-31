import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { assignmentChats } from "../worlds/assignment-chats.ts";

const test = spec.world(assignmentChats, {
  timeout: 480_000, needs: { placement: "local", env: ["WORKERD_BIN", "NODE_PATH"] },
  resources: { surfaces: ["desktop"], services: ["den", "mock"],
    nativeReason: "Exercise the installed extension, native Desktop hash navigation and the existing Cloud conversation after reload." },
});

test("a member can start two assignments and reopen the original private chats", async ({ user, probe, step, evidence, world }) => {
  const wait = { timeoutMs: 60_000 };
  const button = (label: string) => ({ role: "button" as const, label });
  const office = async () => {
    await user.see({ text: "Swarm Office" }, wait);
    await user.click({ text: "Swarm Office" });
    await user.see({ text: "Interview guide" }, wait);
  };
  const first = "Echo: Draft five questions";
  const second = "Echo: Make a short checklist";
  let a = "", b = "";
  await step("before: cancelling the first prompt leaves Cloud chats empty", async () => {
    await user.resizeViewport({ width: 1280, height: 860, deviceScaleFactor: 1 });
    await office();
    await user.click(button("Start chat: Interview guide"));
    await user.see({ text: /Start a private Cloud chat/ }, wait);
    await user.screenshot();
    await user.click(button("Cancel"));
    await user.see({ text: "Chat cancelled." });
    const count = await world.count();
    evidence.recordAssertionEvidence("No chat started", `Cloud chats: ${count}`, count === 0);
    expect(count).toBe(0);
  });
  for (const [title, response] of [["Interview guide", first], ["Launch checklist", second]]) {
    await step(`after: ${title} opens with its own first reply`, async () => {
      if (title !== "Interview guide") await office();
      await user.click(button(`Start chat: ${title}`));
      await user.click(button("Start chat"));
      await user.see({ text: new RegExp(response) }, wait);
      const route = await probe.hash();
      if (title === "Interview guide") {
        a = route;
        await user.type("composer", "Include a question about sound design.");
        await user.press("Enter");
        await user.see({ text: /Echo: Include a question about sound design/ }, wait);
      } else b = route;
      const ok = decodeURIComponent(route).includes("remote:cloud:ses_") && a !== b;
      evidence.recordAssertionEvidence("The native chat has a distinct address", route, ok);
      expect(ok).toBe(true);
      await user.screenshot();
    });
  }
  await step("after reload: each assignment goes back to its original conversation", async () => {
    await user.reload();
    for (const [title, response, route] of [["Interview guide", first, a], ["Launch checklist", second, b]]) {
      await office();
      await user.click(button(`Open chat: ${title}`));
      await user.see({ text: new RegExp(response) }, wait);
      if (route === a) await user.see({ text: /Echo: Include a question about sound design/ }, wait);
      expect(await probe.hash()).toBe(route);
    }
    const count = await world.count();
    evidence.recordAssertionEvidence("Neither reopen created another chat", `Cloud chats: ${count}`, count === 2);
    expect(count).toBe(2);
    await user.screenshot();
  });
  await step("after Cloud access is withdrawn, the open page cannot reopen a saved chat", async () => {
    await office();
    await world.seat(false);
    await user.click(button("Open chat: Interview guide"));
    await user.see({ text: "Check your extension and Cloud chat access." }, wait);
    const route = await probe.hash();
    evidence.recordAssertionEvidence("The member stays on the assignment", route, route !== a && route !== b);
    expect(route).not.toBe(a);
    await user.screenshot();
  });
});
