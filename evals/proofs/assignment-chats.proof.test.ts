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
  await step("after: a member sends and stops follow-ups from Swarm Office", async () => {
    const launch = "Launch checklist";
    const followUp = { role: "textbox" as const, label: `Follow-up: ${launch}` };
    const send = button(`Send follow-up: ${launch}`);
    const open = button(`Open chat: ${launch}`);
    const seeStatus = (title: string, status: RegExp, within = wait.timeoutMs) =>
      probe.eventually(async () => {
        const card = `section:has([aria-label="Open chat: ${title}"])`;
        const { elements } = await probe.dom(`${card} *`);
        return elements.find(({ text, rect }) => status.test(text) && rect.right > rect.left && rect.bottom > rect.top)?.text;
      }, { within, label: `${title} shows ${status}`, until: value => value !== undefined });

    await office();
    await user.see({ text: /Goal/ }, wait);
    await user.see({ text: /Draft five questions for a first conversation with a video editor/ }, wait);
    const interviewStatus = await seeStatus("Interview guide", /^Idle$/);
    await user.type(followUp, "Add a thumbnail check.");
    await user.click(send);
    await user.click(open);
    await user.see({ text: /^Echo: Add a thumbnail check\.$/ }, wait);
    expect(await probe.hash()).toBe(b);
    await user.screenshot();

    await office();
    const idle = await seeStatus(launch, /^Idle$/);
    await user.type(followUp, "slow 12: Draft release notes");
    await user.click(send);
    const working = await seeStatus(launch, /^Working$/);
    await user.screenshot();
    await user.click(button(`Stop: ${launch}`));
    const stopped = await seeStatus(launch, /^(Idle|Stopped)$/, 5_000);
    if (stopped === "Stopped") await user.see({ text: /1 idle · 1 stopped/ }, wait);
    await user.screenshot();
    await user.click(open);
    await user.see({ text: "slow 12: Draft release notes" }, wait);
    await user.notSee({ text: /Working:\s*Draft release notes — done\./ });
    const stoppedRoute = await probe.hash();
    expect(stoppedRoute).toBe(b);
    evidence.recordAssertionEvidence(
      "Swarm Office shows the assignment goal, sends to the original chat, and stops a running reply",
      `Interview guide: Goal · ${interviewStatus}. Launch checklist replied “Echo: Add a thumbnail check.”; the slow reply went ${idle} → ${working} → ${stopped} without finishing.`,
      stoppedRoute === b && interviewStatus === "Idle" && idle === "Idle" && working === "Working" && (stopped === "Stopped" || stopped === "Idle"),
    );
  });
  await step("a provider refusal still counts as an error on the affected assignment", async () => {
    await office();
    await user.type({ role: "textbox", label: "Follow-up: Launch checklist" }, "Queue proof failure");
    await user.click(button("Send follow-up: Launch checklist"));
    await user.see({ text: /1 idle · 1 error/ }, wait);
    const badge = async (title: string) => (await probe.dom(`section:has([aria-label="Open chat: ${title}"]) [data-status]`)).elements[0]?.text;
    const interview = await badge("Interview guide");
    const launch = await badge("Launch checklist");
    evidence.recordAssertionEvidence("Only the refused follow-up shows an error", `Interview guide: ${interview}. Launch checklist: ${launch}.`,
      interview === "Idle" && launch === "Error");
    expect([interview, launch]).toEqual(["Idle", "Error"]);
    await user.screenshot();
  });
  await step("after Cloud access is withdrawn, the open page cannot reopen a saved chat", async () => {
    await world.seat(false);
    await user.click(button("Open chat: Interview guide"));
    await user.see({ text: "Check your extension and Cloud chat access." }, wait);
    const route = await probe.hash();
    evidence.recordAssertionEvidence("The member stays on the assignment", route, route !== a && route !== b);
    expect(route).not.toBe(a);
    await user.screenshot();
  });
});
