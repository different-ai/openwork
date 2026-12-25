import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { chatImages } from "../worlds/chat-images.ts";

const test = spec.world(chatImages, { timeout: 420_000, needs: { commands: ["bun"] }, resources: { surfaces: ["appWeb"], services: ["mock"] } });
const WAIT_MS = 90_000;

test("images the assistant inspects stay in one row, and images it shares are easy to browse", async ({ world, user, probe, step, evidence }) => {
  const open = async (turn: typeof world.many) => {
    const row = { testId: `sidebar-session-${turn.sessionId}` };
    await user.see(row, { timeoutMs: WAIT_MS });
    await user.click(row);
    await user.see("composer", { editable: true, timeoutMs: WAIT_MS });
  };
  const measured = (turn: typeof world.many, label: string, until: (value: Awaited<ReturnType<typeof world.measure>>) => boolean) =>
    probe.eventually(() => world.measure(turn.sessionId), { within: WAIT_MS, label, until });
  const ask = async (turn: typeof world.many) => {
    await open(turn);
    await user.type("composer", turn.prompt);
    await user.press("Enter");
  };
  const viewerAt = (position: string) => probe.eventually(world.viewer, { within: 8_000, label: `the viewer shows ${position}`, until: viewer => viewer.position === position && viewer.drawn });
  const closeViewer = async () => {
    await user.press("Escape");
    await probe.eventually(world.viewer, { within: 8_000, label: "the viewer closes", until: viewer => !viewer.open });
  };

  await step("after: thirty image reads take one row with three thumbnails and the rest counted", async () => {
    await ask(world.many);
    const reply = await measured(world.many, "the review finishes with its images folded", value => value.prose.includes("look fine") && value.strip.includes("+27"));
    await user.screenshot();
    evidence.recordAssertionEvidence("Thirty reads no longer bury the answer", `Conversation height: about 6,400 → ${reply.height} px. Thumbnails: ${reply.thumbnails.length}, ${reply.strip}. Large images: 30 → ${reply.large.length}.`, reply.height < 400 && reply.large.length === 0);
    expect(reply.height).toBeLessThan(400);
    expect(reply.large).toEqual([]);
    expect(reply.thumbnails).toEqual(["Open frame-28.png", "Open frame-29.png", "Open frame-30.png"]);
  });

  await step("when: the person opens the last thumbnail, the arrow keys reach every image in order", async () => {
    await user.click({ role: "button", label: "Open frame-30.png" });
    const last = await viewerAt("30 / 30");
    expect(last.name).toBe("frame-30.png");
    expect(last.atEnd).toBe(true);
    await user.screenshot();
    await user.press("ArrowRight");
    await user.press("ArrowLeft");
    const previous = await viewerAt("29 / 30");
    for (let position = 28; position >= 1; position -= 1) await user.press("ArrowLeft");
    const first = await viewerAt("1 / 30");
    evidence.recordAssertionEvidence("Hidden images are reachable without closing the viewer", `${last.position} ${last.name}, ${previous.position} ${previous.name}, ${first.position} ${first.name}. Previous disabled at the start: ${first.atStart}.`, first.name === "frame-01.png" && first.atStart);
    expect(previous.name).toBe("frame-29.png");
    expect(first.name).toBe("frame-01.png");
    expect(first.atStart).toBe(true);
    await closeViewer();
    const after = await measured(world.many, "focus returns to the thumbnail", value => value.focused === "Open frame-30.png");
    expect(after.focused).toBe("Open frame-30.png");
  });

  await step("after: looking at eight and sharing two shows one row and only the two", async () => {
    await ask(world.share);
    const reply = await measured(world.share, "the two shared images appear", value => value.strip.includes("+5") && value.large.length === 2);
    evidence.recordAssertionEvidence("Only shared images are large", `Large: ${reply.large.map(image => image.name).join(", ")}. Row: ${reply.strip}, ${reply.thumbnails.length} thumbnails.`, reply.large.length === 2);
    await user.screenshot();
    expect(reply.large.map(image => image.name)).toEqual(["Frame 2", "Frame 5"]);
    expect(reply.large[0]?.top).toBe(reply.large[1]?.top);
    await user.click({ role: "button", label: "Expand Frame 5" });
    const viewer = await viewerAt("2 / 2");
    expect(viewer.name).toBe("Frame 5");
    expect(viewer.download).toBe("frame-05.png");
    await closeViewer();
  });

  await step("after: eight shared images sit side by side as a gallery", async () => {
    await ask(world.gallery);
    const reply = await measured(world.gallery, "all eight images appear", value => value.large.length === 8);
    const rows = new Set(reply.large.map(image => image.top)).size;
    evidence.recordAssertionEvidence("The gallery uses the width of the reply", `Images: ${reply.large.length} in ${rows} rows (before: 8 rows).`, rows <= 4);
    await user.screenshot();
    expect(rows).toBeLessThanOrEqual(4);
    expect(reply.large.map(image => image.name)).toEqual(Array.from({ length: 8 }, (_, index) => `Frame ${index + 1}`));
  });

  await step("when: one image is read twice, every read stays in the order it happened", async () => {
    await ask(world.again);
    await measured(world.again, "three reads are folded", value => value.thumbnails.length === 3);
    await user.click({ testId: "completed-work-rail" });
    await user.see({ text: /3 reads, 2 files/ });
    await user.screenshot();
    await user.click({ role: "button", label: "Open frame-02.png" });
    const middle = await viewerAt("2 / 3");
    await user.press("ArrowLeft");
    const first = await viewerAt("1 / 3");
    await user.press("ArrowRight");
    await user.press("ArrowRight");
    const last = await viewerAt("3 / 3");
    expect([first.name, middle.name, last.name]).toEqual(["frame-01.png", "frame-02.png", "frame-01.png"]);
    await closeViewer();
  });

  await step("after: linked images get previews below the sentence, and a named file does not", async () => {
    await ask(world.linked);
    const reply = await measured(world.linked, "two previews appear", value => value.large.length === 2);
    await user.screenshot();
    expect(reply.large.map(image => image.name)).toEqual(["Open frame-01.png", "Open frame-08.png"]);
    expect(reply.prose).toContain("the opening");
    expect(reply.prose).toContain("frames/frame-03.png");
  });

  await step("after: a reload keeps the row, and a narrow window keeps every image reachable", async () => {
    await user.reload();
    await open(world.many);
    const reloaded = await measured(world.many, "the saved row returns", value => value.strip.includes("+27"));
    expect(reloaded.large).toEqual([]);
    await world.resize(420, 900);
    const narrow = await measured(world.many, "one thumbnail remains at 420 px", value => value.thumbnails.length === 1 && value.strip.includes("+29"));
    evidence.recordAssertionEvidence("The row still fits", `At 420 px: ${narrow.strip} and ${narrow.thumbnails.join()}. Sideways overflow: ${narrow.overflow} px.`, narrow.overflow === 0);
    await user.screenshot();
    expect(narrow.overflow).toBe(0);
  });
});
