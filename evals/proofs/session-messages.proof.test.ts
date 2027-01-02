import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { question, sessionMessages, suggestion } from "../worlds/assignment-chats.ts";

const test = spec.world(sessionMessages, {
  timeout: 420_000, needs: { placement: "local", env: ["WORKERD_BIN", "NODE_PATH"] },
  resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});

test("a member lets two existing private chats review an assignment together", async ({ user, world, probe, step, evidence }) => {
  const wait = { timeoutMs: 45_000 };
  const button = (label: string) => ({ role: "button" as const, label });
  const office = async () => {
    await user.see({ text: "Swarm Office" }, wait);
    await user.click({ text: "Swarm Office" });
    await user.see({ text: "Interview guide" }, wait);
  };

  await step("the member starts a separate chat for each assignment", async () => {
    await user.resizeViewport({ width: 1320, height: 960, deviceScaleFactor: 1 });
    for (const [name, answer] of [["Interview guide", /Echo: Draft five questions/], ["Launch checklist", /Echo: Make a short checklist/]] as const) {
      await office();
      await user.click(button(`Start chat: ${name}`));
      await user.see(button("Start chat"), wait);
      await user.click(button("Start chat"));
      await user.see({ text: answer }, wait);
    }
    await office();
    await user.see({ text: /2\/2 started · 2 idle/ }, wait);
    const count = await world.count();
    evidence.recordAssertionEvidence("Two independent chats exist", `${count} chats before review`, count === 2);
    expect(count).toBe(2);
    await user.screenshot();
  });

  await step("the member can decline the proposed exchange between these two chats", async () => {
    await user.see(button("Ask for review"), wait);
    await user.click(button("Ask for review"));
    await user.see(button("Allow messages"), wait);
    await user.see({ text: "Interviewer" });
    await user.see({ text: "Producer" });
    await user.see({ text: "Check recording and publishing requirements." });
    await user.screenshot();
    await user.click(button("Cancel"));
    await user.see({ text: "Chat messaging cancelled." }, wait);
    const { requests, replies } = world.activity();
    evidence.recordAssertionEvidence("Nothing went to the other chat", `${requests} requests, ${replies} replies`, requests + replies === 0);
    expect(requests + replies).toBe(0);
  });

  await step("after: the producer replies in the original chat after the member leaves Swarm Office", async () => {
    await user.click(button("Ask for review"));
    await user.see(button("Allow messages"), wait);
    await user.click(button("Allow messages"));
    await user.see(button("Stop messaging"), wait);
    await probe.eventually(world.activity, { within: 30_000, label: "the producer starts reviewing", until: a => a.replies === 1 });
    await user.click(button("Open chat: Interview guide"));
    await user.see({ text: /Echo: Draft five questions/ }, wait);
    const pending = world.activity().arrivals === 0;
    world.finishReview();
    await user.see({ text: /Added the audio playback check to the guide/ }, wait);
    const { requests, replies, arrivals } = world.activity();
    const ok = pending && requests === 1 && replies === 1 && arrivals === 1;
    evidence.recordAssertionEvidence("One answer returned to the original conversation", `${requests} request, ${replies} reply, ${arrivals} answer received after leaving Swarm Office.`, ok);
    expect(ok).toBe(true);
    await user.screenshot();
  });

  await step("after reload: stopping messages keeps the exchange and both original chats", async () => {
    await user.reload();
    await office();
    await user.see({ text: new RegExp(question.slice(0, -1)) }, wait);
    await user.see({ text: new RegExp(suggestion) }, wait);
    await user.see({ text: "Interviewer to Producer" }, wait);
    await user.see({ text: "Producer replied to Interviewer" }, wait);
    await user.see({ text: /· Replied/ }, wait);
    await user.click(button("Stop messaging"));
    await user.see({ text: "Messaging stopped" }, wait);
    await user.see({ text: new RegExp(suggestion) });
    const [count, other] = await Promise.all([world.count(), world.count("teammate")]);
    const { requests, replies, arrivals } = world.activity();
    const ok = count === 2 && other === 0 && requests === 1 && replies === 1 && arrivals === 1;
    evidence.recordAssertionEvidence("Reopening kept the exchange private and did not repeat the request",
      `Member: ${count} chats. Teammate: ${other} chats. ${requests} request, ${replies} reply, ${arrivals} delivery.`, ok);
    expect(ok).toBe(true);
    await user.screenshot();
  });

  await step("the member continues in the original producer chat with normal private messaging", async () => {
    await user.click(button("Open chat: Launch checklist"));
    await user.see({ text: /Echo: Make a short checklist/ }, wait);
    await user.see({ text: /Which recording check should we add/ }, wait);
    await user.type("composer", "Keep the checklist in this chat.");
    await user.press("Enter");
    await user.see({ text: /Your checklist is still here/ }, wait);
    const count = await world.count();
    const { privateFollowUp, requests, replies, arrivals } = world.activity();
    const ok = privateFollowUp && count === 2 && requests === 1 && replies === 1 && arrivals === 1;
    evidence.recordAssertionEvidence("The native composer continued the same private conversation",
      `${count} chats. ${requests} request and ${replies} reply. Private follow-up: ${privateFollowUp}.`, ok);
    expect(ok).toBe(true);
    await user.screenshot();
  });
});
