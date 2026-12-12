import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { remoteSessionAnswers } from "../worlds/remote-session-answers.ts";
import { remoteSessionOpenCodeClient } from "../worlds/remote-session-opencode-client.ts";

const answers = spec.world(remoteSessionAnswers, {
  timeout: 420_000,
  resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
  needs: { commands: ["bun"] },
});

const client = spec.world(remoteSessionOpenCodeClient, {
  timeout: 300_000,
  resources: { surfaces: [], services: ["den"] },
});

const SOON = 60_000;
const AT_ONCE = 1_000;

answers("a person's answer to a task on their other computer shows the moment they give it", async ({ world, user, probe, step, evidence }) => {
  const count = async (selector: string) => (await probe.dom(selector)).elements.length;
  const text = async (selector: string) => (await probe.dom(selector)).elements.map((element) => element.text.trim()).join(" ");
  /** Milliseconds until the page shows it, read every 20 ms; null when it never does within the limit. */
  const shownWithin = async (selector: string, withinMs: number, from = Date.now()) => {
    try {
      await probe.eventually(() => count(selector), { within: withinMs, intervalMs: 20, label: selector, until: (found) => found > 0 });
      return Date.now() - from;
    } catch {
      return null;
    }
  };

  await step("before: the task is working on Studio Mac and asks nothing yet", async () => {
    await user.see("composer", { editable: true });
    await user.type("composer", world.prompt);
    await user.press("Enter");
    await user.see({ text: world.title }, { timeoutMs: SOON });
    const buttons = await count("[data-remote-thread-answers] button");
    evidence.recordAssertionEvidence("The row shows the task and no question", `row "${world.title}"; answer buttons: ${buttons}`, buttons === 0);
    expect(buttons).toBe(0);
    await user.screenshot();
  });

  await step("the question is on the row as soon as Studio Mac reports it", async () => {
    const reportedAt = await world.askQuestion();
    const shownMs = await shownWithin('[data-remote-thread-answer-option="main"]', 15_000, reportedAt);
    evidence.recordAssertionEvidence("Den has the question -> its options are on the row", `${shownMs} ms`, shownMs !== null && shownMs < 2_000);
    expect(shownMs).not.toBeNull();
    expect(shownMs ?? Infinity).toBeLessThan(2_000);
    await user.see({ role: "button", label: "Answer main" });
    await user.screenshot();
  });

  await step("opening the task shows the whole question, with each option's description", async () => {
    const openedAt = Date.now();
    await user.click({ role: "button", label: "Other answer…" });
    const shownMs = await shownWithin("[data-remote-answer=question]", SOON, openedAt);
    await user.see({ text: world.question.question }, { timeoutMs: SOON });
    await user.see({ text: "Everything merged since the last release" });
    evidence.recordAssertionEvidence("Opening the task -> the question card is on screen", `${shownMs} ms; Studio Mac had served ${world.requestsTaken()} requests by then`, shownMs !== null);
    expect(shownMs).not.toBeNull();
    await user.screenshot();
  });

  await step("after: choosing main shows \"You answered: main\" and the task as working, before Studio Mac has picked the answer up", async () => {
    // Studio Mac is between two of its checks with Den: nothing reaches it until it checks again.
    world.setChecking(false);
    await user.click({ text: "Only what already shipped" });
    const receiptMs = await shownWithin("[data-remote-answer-receipt]", 2_500);
    const receipt = receiptMs === null ? "" : await text("[data-remote-answer-receipt]");
    const working = await count("[data-remote-thread-state=running]");
    const received = world.answers().length;
    evidence.recordAssertionEvidence("Choosing main -> the answer is shown as given, with the task working",
      receiptMs === null
        ? "no answer shown within 2500 ms: the card waits for Studio Mac's round trip"
        : `"${receipt}" ${receiptMs} ms after the click; task shown as working: ${working > 0}; answers Studio Mac had received: ${received}`,
      receiptMs !== null && receiptMs < AT_ONCE && working > 0 && received === 0);
    expect(receiptMs).not.toBeNull();
    expect(receiptMs ?? Infinity).toBeLessThan(AT_ONCE);
    expect(receipt).toBe("You answered: main");
    expect(working).toBeGreaterThan(0);
    expect(received).toBe(0);
    expect(await count("[data-remote-answer=question]")).toBe(0);
    await user.screenshot();
  });

  await step("then Studio Mac receives exactly that answer, once, and its approval request shows without another read of the conversation", async () => {
    world.setChecking(true);
    const received = await probe.eventually(() => world.answers(), { within: SOON, intervalMs: 20, label: "Studio Mac receives the answer", until: (value) => value.length > 0 });
    // From here Studio Mac serves nothing more, so the approval can only come from what Den already holds.
    world.setChecking(false);
    const servedBefore = world.requestsTaken();
    const receivedAt = Date.now();
    const shownMs = await shownWithin("[data-remote-answer=permission]", 15_000, receivedAt);
    const served = world.requestsTaken() - servedBefore;
    evidence.recordAssertionEvidence("Studio Mac got the answer once; its approval request is on screen",
      `received ${JSON.stringify(received)}; approval card ${shownMs} ms after Studio Mac took the answer; requests Studio Mac served meanwhile: ${served}`,
      received.length === 1 && shownMs !== null && shownMs < 2_000 && served === 0);
    expect(received).toEqual([{ kind: "question", requestId: "form_branch", answers: [["main"]] }]);
    expect(shownMs).not.toBeNull();
    expect(shownMs ?? Infinity).toBeLessThan(2_000);
    expect(served).toBe(0);
    await user.see({ text: `Permission on ${world.computer}` });
    await user.see({ text: world.permission.command });
    await user.screenshot();
  });

  await step("an approval that was already decided on Studio Mac is undone here, with the reason in plain words", async () => {
    world.answerOnThatComputer();
    world.setChecking(true);
    await user.click({ role: "button", label: "Allow once" });
    await user.see({ text: "That was already answered, or the task has moved on." }, { timeoutMs: SOON });
    const receipts = await count("[data-remote-answer-receipt]");
    const retry = (await probe.dom("[data-remote-answer-error] button")).elements.length;
    const received = world.answers();
    evidence.recordAssertionEvidence("A refused approval is not shown as given and cannot be sent again",
      `message "That was already answered, or the task has moved on."; answers shown as given: ${receipts}; Try again buttons: ${retry}; approvals Studio Mac accepted: ${received.length - 1}`,
      receipts === 0 && retry === 0 && received.length === 1);
    expect(receipts).toBe(0);
    expect(retry).toBe(0);
    expect(received).toHaveLength(1);
    await user.screenshot();
  });

  await step("when Studio Mac reports what was decided there, the task finishes and nothing is left to answer", async () => {
    const done = await world.reportDecidedThere();
    await user.see({ text: done }, { timeoutMs: SOON });
    const open = await count("[data-remote-answer], [data-remote-answer-error], [data-remote-thread-state=waiting]");
    evidence.recordAssertionEvidence("The finished task shows its result and no open request", `"${done}"; open requests or errors on screen: ${open}`, open === 0);
    expect(open).toBe(0);
    await user.screenshot();
  });
});

function spread(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  return { slowest: sorted.at(-1) ?? 0, text: `${sorted.join(", ")} ms` };
}

client("a self-hosted OpenCode client hears about queued work immediately after its organization turns live sync back on", async ({ world, probe, step, evidence }) => {
  const SAMPLES = 5;
  const queueAtAnyMoment = async () => {
    const heard: number[] = [];
    for (let index = 0; index < SAMPLES; index += 1) heard.push(await world.queueWorkAtAnyMoment());
    return heard;
  };
  const longestAsk = () => Math.max(0, ...world.workChecks().map((check) => (check.endedAt ?? Date.now()) - check.startedAt));

  await step("before: the self-hosted organization has opted out, so the client asks Den for work about every three seconds", async () => {
    const from = Date.now();
    const heard = spread(await queueAtAnyMoment());
    const checks = world.workChecks().filter((check) => check.startedAt >= from);
    const perMinute = Math.round(checks.length / ((Date.now() - from) / 60_000));
    const held = checks.filter((check) => check.held).length;
    evidence.recordAssertionEvidence(`${SAMPLES} tasks queued with live sync off`,
      `queued -> the client's next answer from Den: ${heard.text}; the client asked ${perMinute} times a minute; asks Den held open: ${held}`,
      held === 0);
    expect(held).toBe(0);
  });

  await step("after: the organization turns live sync back on, and Den answers a held work check within a quarter of a second of work being queued", async () => {
    await world.turnOnLiveSync();
    const holding = await probe.eventually(longestAsk, { within: 15_000, intervalMs: 100, label: "Den holds one of the client's asks open", until: (ms) => ms >= 1_500 }).then(() => true, () => false);
    const from = Date.now();
    const heard = spread(await queueAtAnyMoment());
    const checks = world.workChecks().filter((check) => check.startedAt >= from);
    const held = checks.filter((check) => check.held).length;
    evidence.recordAssertionEvidence(`${SAMPLES} tasks queued with live sync on`,
      `queued -> the client's next answer from Den: ${heard.text}; asks Den held open: ${held} of ${checks.length}`,
      holding && heard.slowest < 250 && held > 0);
    expect(holding).toBe(true);
    expect(held).toBeGreaterThan(0);
    expect(heard.slowest).toBeLessThan(250);
  });

  await step("then, with nothing queued, one ask stays open for many seconds and the client still counts as connected", async () => {
    const openMs = await probe.eventually(longestAsk, { within: 40_000, intervalMs: 250, label: "an ask held open for 15 seconds", until: (ms) => ms >= 15_000 });
    const online = await world.clientOnline();
    evidence.recordAssertionEvidence("A quiet client with live sync on", `Den held one ask open for ${openMs} ms (without live sync the client asks again every 3000 ms); Den lists the client as connected: ${online}`, openMs >= 15_000 && online);
    expect(online).toBe(true);
  });
});
