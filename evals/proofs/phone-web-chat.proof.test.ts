import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { phoneWebChat } from "../worlds/phone-web-chat.ts";

const test = spec.world(phoneWebChat, {
  timeout: 360_000, needs: { placement: "local", env: ["WORKERD_BIN", "NODE_PATH"] },
  resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});

test("a phone user can get a private answer without buying a computer and come back to setup later", async ({ user, world, probe, evidence, step }) => {
  const wait = { timeoutMs: 60_000 };
  const button = (label: string) => ({ role: "button" as const, label });
  const prompt = "Draft a short agenda for Friday.";
  const reply = `Echo: ${prompt}`;
  await step("before: a free workspace has no computer subscription and no chats", async () => {
    await user.see("composer", wait);
    await user.see({ text: "What do you need done?" }, wait);
    await user.notSee({ text: "Review in Stripe" });
    const access = await world.billing();
    const count = (await world.mine()).length;
    const ready = access.memberCanChat && !access.memberHasAccess && count === 0;
    evidence.recordAssertionEvidence("The composer is ready before any purchase", `Can chat: ${access.memberCanChat}. Computer access: ${access.memberHasAccess}. Chats: ${count}.`, ready);
    expect(ready).toBe(true);
    await user.screenshot();
  });
  await step("the draft stays editable across a reload without sending", async () => {
    await user.type("composer", prompt);
    await user.see({ text: prompt });
    await user.reload();
    await user.see({ text: prompt }, wait);
    const count = (await world.mine()).length;
    evidence.recordAssertionEvidence("The draft has not run", `Chats before Send: ${count}.`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("after: Send brings back one answer that only the author can see", async () => {
    await user.click(button("Run task"));
    await user.see({ text: reply }, wait);
    const [mine, other] = await Promise.all([world.mine(), world.teammate()]);
    const route = await probe.hash();
    const privateChat = mine.length === 1 && other.length === 0 && route.includes(mine[0].sessionId);
    evidence.recordAssertionEvidence("The reply belongs to this chat alone", `Author: ${mine.length} chat. Teammate: ${other.length}.`, privateChat);
    expect(privateChat).toBe(true);
    await user.screenshot();
  });
  await step("after: copying the desktop link adds no progress beyond the answer and teammate invitation", async () => {
    await user.click(button("Open sidebar"));
    await user.click(button("Get set up"));
    await user.see({ text: "2 of 4" }, wait);
    await user.click({ text: "Get the desktop app" });
    await user.click(button("Copy link"));
    await user.see({ text: /Link copied|Select and copy/ });
    await user.see({ text: "2 of 4" });
    await user.screenshot();
    await user.reload();
    await user.see(button("Check desktop sign-in"), wait);
    await user.see({ text: "2 of 4" });
    await user.click(button("Back to chat"));
    await user.see({ text: reply }, wait);
    const count = (await world.mine()).length;
    const access = await world.billing();
    evidence.recordAssertionEvidence("No duplicate chat or purchase", `Chats: ${count}. Computer access: ${access.memberHasAccess}.`, count === 1 && !access.memberHasAccess);
    expect(count).toBe(1);
    expect(access.memberHasAccess).toBe(false);
    await user.screenshot();
  });
});
