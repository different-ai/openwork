import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { longHistory, longHistoryLast } from "../worlds/chat.ts";

const test = spec.world((seed) => longHistory(seed, { holdAncillaryReads: true }), {
  timeout: 360_000,
  resources: { surfaces: ["appWeb"], services: [] },
});

test("a reader returns to the same lines after switching conversations", async ({ world, user, probe, step, evidence }) => {
  const open = async (id: string) => {
    const row = { testId: `sidebar-session-${id}` };
    await user.see(row, { timeoutMs: 60_000 });
    await user.click(row);
    await probe.eventually(() => probe.hash(), {
      within: 15_000, label: "The selected conversation opens", until: hash => hash.includes(id),
    });
    await probe.eventually(() => probe.dom(`[data-session-surface-id="${id}"]`), {
      within: 15_000, label: "The selected conversation is on screen", until: result => result.elements.length === 1,
    });
    const menuOpen = async () => (await probe.dom('[data-composer-menu-open="true"]')).elements.length > 0;
    if (await menuOpen()) {
      await user.press("Escape");
      await probe.eventually(menuOpen, { within: 5_000, label: "The model picker closes", until: open => !open });
    }
  };
  const viewport = `[data-session-surface-id="${world.session.sessionId}"] [data-thread-scroll]`;
  const read = async () => {
    const [window, ...messages] = (await probe.dom(`${viewport}, ${viewport} [data-message-id]`)).elements;
    if (!window?.rect.height) return null;
    const frame = window.rect;
    const visible = messages.filter(({ rect }) => rect.height > 0 && rect.top < frame.bottom && rect.bottom > frame.top);
    const line = visible.find(row => row.text.includes("Stored history message"));
    return {
      frame,
      latest: visible.some(row => row.text.includes(longHistoryLast)),
      line: line?.text.match(/Stored history message \d+ of \d+/)?.[0],
      offset: line ? line.rect.top - frame.top : null,
    };
  };
  const atEnd = () => probe.eventually(read, {
    within: 30_000, label: "The newest message is in view", until: value => Boolean(value?.latest),
  });
  const jump = { role: "button", label: "Jump to latest" } as const;
  await user.resizeViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const saved = await step("before: the reader scrolls up from the end of a long conversation", async () => {
    await open(world.session.sessionId);
    const end = await atEnd();
    if (!end) throw new Error("Missing conversation");
    const { left, top, width, height } = end.frame;
    await user.wheelAt({ x: left + width * 0.8, y: top + height / 4, deltaY: -520 });
    await user.see(jump);
    const reading = await probe.eventually(read, {
      within: 10_000, label: "Earlier messages fill the window", until: value => Boolean(value?.line && !value.latest),
    });
    if (!reading?.line || reading.offset === null) throw new Error("No earlier message to return to");
    evidence.recordAssertionEvidence("The latest message has left the screen", reading.line, !reading.latest);
    await user.screenshot();
    return { text: reading.line, offset: reading.offset };
  });
  await step("the reader opens an empty conversation in the sidebar", async () => {
    await open(world.other.sessionId);
    await user.see("composer", { editable: true, timeoutMs: 30_000 });
    const empty = (await probe.dom("[data-thread-scroll] [data-message-id]")).elements.length === 0;
    evidence.recordAssertionEvidence("No messages carried over", world.other.title, empty);
    expect(empty).toBe(true);
    await user.screenshot();
  });
  await step("after: the same message returns at the same height", async () => {
    await open(world.session.sessionId);
    await user.see(jump, { timeoutMs: 30_000 });
    const returned = await probe.eventually(read, {
      within: 10_000, label: "The conversation is readable", until: value => Boolean(value?.line || value?.latest),
    });
    if (!returned || returned.offset === null) throw new Error("No earlier message visible after returning");
    const drift = Math.abs(returned.offset - saved.offset);
    const correct = returned.line === saved.text && !returned.latest && drift <= 4;
    evidence.recordAssertionEvidence("The reading position is preserved", `${returned.line}, moved ${drift}px`, correct);
    expect(correct).toBe(true);
    await user.screenshot();
  });
  await step("Jump to latest brings the newest message back into view", async () => {
    await user.click(jump);
    const latest = await atEnd();
    await user.notSee(jump);
    evidence.recordAssertionEvidence("The reader reaches the end on request", longHistoryLast, Boolean(latest?.latest));
    expect(latest?.latest).toBe(true);
    await user.screenshot();
  });
});
