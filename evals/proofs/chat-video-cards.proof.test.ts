import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { chatVideoCards } from "../worlds/chat-video-cards.ts";

const test = spec.world(chatVideoCards, {
  timeout: 240_000,
  needs: { commands: ["bun"] },
  resources: { surfaces: ["appWeb"], services: ["mock"] },
});

const WAIT_MS = 40_000;
const TABLE_CLIPS = ["film-final.mp4", "newborn-normal.mp4", "newborn-quarter.mp4", "blocks-normal.mp4", "blocks-quarter.mp4"];
const FIRST_TILE = { role: "button", label: "Play film-final.mp4" } as const;

test("a reader can scan video links and play the clips without bulky players in the conversation", async ({ world, user, probe, step, evidence }) => {
  const open = async (sessionId: string) => {
    const row = { testId: `sidebar-session-${sessionId}` };
    await user.see(row, { timeoutMs: WAIT_MS });
    await user.click(row);
    await probe.eventually(() => probe.hash(), {
      within: WAIT_MS, label: "the selected conversation opens", until: hash => hash.includes(sessionId),
    });
    await user.see("composer", { editable: true, timeoutMs: WAIT_MS });
  };
  const ask = async (turn: typeof world.table) => {
    await open(turn.sessionId);
    await user.type("composer", turn.prompt);
    await user.press("Enter");
    await probe.eventually(async () => (await world.measure(turn.sessionId)).paragraph, {
      within: WAIT_MS, label: "the reply arrives", until: paragraph => paragraph.length > 0,
    });
  };
  const readTiles = async (sessionId: string, files: string[]) => {
    const reply = await probe.eventually(() => world.measure(sessionId), {
      within: WAIT_MS,
      label: `${files.length} video thumbnails show their frames on screen`,
      until: ({ tiles }) => tiles.length === files.length && tiles.every(tile => tile.ready && tile.width > 0 && tile.onScreen),
    });
    expect(reply.tiles.map(tile => tile.label)).toEqual(files.map(file => `Play ${file}`));
    return reply;
  };
  const viewerAt = (position: string) => probe.eventually(world.viewer, {
    within: 8_000, label: `the viewer displays ${position}`,
    until: viewer => viewer.open && viewer.position === position,
  });

  await step("after: the table keeps its Watch links and the five clips appear below the reply", async () => {
    await ask(world.table);
    expect((await world.measure(world.table.sessionId)).inlinePlayers).toBe(0);
    const reply = await readTiles(world.table.sessionId, TABLE_CLIPS);
    expect(reply.rowHeights).toHaveLength(3);
    for (const height of reply.rowHeights) {
      expect(height).toBeGreaterThan(0);
      expect(height).toBeLessThan(60);
    }
    expect(reply.replyHeight).toBeGreaterThan(0);
    expect(reply.replyHeight).toBeLessThan(600);
    expect(reply.tableLinks).toEqual(["Watch", "Watch", "Watch", "Watch"]);
    expect(reply.headingLinks).toEqual(["Watch the final film"]);
    expect(reply.inlinePlayers).toBe(0);
    evidence.recordAssertionEvidence("The reply is compact and all five thumbnails show real frames", `Reply height: 896 → ${reply.replyHeight.toFixed(1)} px. Table rows: ${reply.rowHeights.map(height => height.toFixed(1)).join(", ")} px (baseline body rows: 216 px). Links: ${reply.headingLinks.join(", ")}; ${reply.tableLinks.join(", ")}. Inline players: 5 → ${reply.inlinePlayers}. On-screen frame widths: ${reply.tiles.map(tile => tile.width).join(", ")} px.`, reply.replyHeight > 0 && reply.replyHeight < 600 && reply.rowHeights.every(height => height < 60) && reply.inlinePlayers === 0 && reply.tiles.length === 5);
    await user.screenshot();
  });

  await step("when: the links are in a sentence, the reader still sees the original sentence", async () => {
    await ask(world.sentence);
    const reply = await readTiles(world.sentence.sessionId, ["blocks-normal.mp4", "blocks-quarter.mp4"]);
    expect(reply.paragraph).toBe(world.sentence.visibleText);
    expect(reply.inlinePlayers).toBe(0);
    evidence.recordAssertionEvidence("The sentence reads as written with two separate video tiles", `“${reply.paragraph}” On-screen tiles: ${reply.tiles.length}; inline players: ${reply.inlinePlayers}.`, reply.paragraph === world.sentence.visibleText && reply.tiles.length === 2 && reply.inlinePlayers === 0);
    await user.screenshot();
  });

  await step("when: the reply only names files, they remain code text without tiles", async () => {
    await ask(world.mention);
    await user.notSee({ role: "button", label: /^Play .*\.mp4$/ });
    const reply = await world.measure(world.mention.sessionId);
    expect(reply.paragraph).toBe(world.mention.visibleText);
    expect(reply.code).toEqual(["reviews/film-final.mp4", "reviews/blocks-normal.mp4"]);
    expect(reply.tiles).toHaveLength(0);
    expect(reply.inlinePlayers).toBe(0);
    evidence.recordAssertionEvidence("Naming a file does not create a preview", `Code text: ${reply.code.join(" and ")}. Tiles: ${reply.tiles.length}; inline players: ${reply.inlinePlayers}.`, reply.paragraph === world.mention.visibleText && reply.tiles.length === 0 && reply.inlinePlayers === 0);
    await user.screenshot();
  });

  await step("when: the reader clicks the first tile, the viewer opens and plays it", async () => {
    await open(world.table.sessionId);
    await user.click(FIRST_TILE);
    const first = await viewerAt("1 / 5");
    expect(first.name).toBe("film-final.mp4");
    expect(first.controls).toBe(true);
    expect(first.previousDisabled).toBe(true);
    const playing = await probe.eventually(world.viewer, {
      within: 8_000, intervalMs: 100, label: "playback advances on the first clip",
      until: viewer => viewer.position === "1 / 5" && viewer.time > first.time + 0.2,
    });
    expect(playing.time).toBeGreaterThan(first.time + 0.2);
    evidence.recordAssertionEvidence("The first clip plays with native controls and no previous clip", `${first.name}, ${first.position}; playback advanced from ${first.time.toFixed(2)}s to ${playing.time.toFixed(2)}s. Previous disabled: ${first.previousDisabled}.`, playing.time > first.time + 0.2 && first.controls && first.previousDisabled);
    await user.screenshot();
  });

  await step("then: Right and Left move between the first two clips", async () => {
    await user.press("ArrowRight");
    const second = await viewerAt("2 / 5");
    expect(second.name).toBe("newborn-normal.mp4");
    expect(second.previousDisabled).toBe(false);
    await user.screenshot();
    await user.press("ArrowLeft");
    const first = await viewerAt("1 / 5");
    expect(first.name).toBe("film-final.mp4");
    expect(first.previousDisabled).toBe(true);
    evidence.recordAssertionEvidence("Arrow keys change the clip and update the position", `Right: ${second.position}, ${second.name}. Left: ${first.position}, ${first.name}; Previous disabled: ${first.previousDisabled}.`, second.name === "newborn-normal.mp4" && first.name === "film-final.mp4" && first.previousDisabled);
  });

  await step("then: Escape closes the viewer and returns focus to the first tile", async () => {
    await user.press("Escape");
    const closed = await probe.eventually(world.viewer, { within: 8_000, label: "the viewer closes", until: viewer => !viewer.open });
    const reply = await probe.eventually(() => world.measure(world.table.sessionId), {
      within: 8_000, label: "focus returns to the first video tile", until: value => value.firstTileFocused,
    });
    expect(closed.open).toBe(false);
    expect(reply.firstTileFocused).toBe(true);
    evidence.recordAssertionEvidence("The reader can continue from the same tile after closing", `Viewer open: ${closed.open}. Tile focused: ${reply.firstTileFocused ? reply.tiles[0]?.label : "none"}.`, !closed.open && reply.firstTileFocused);
    await user.screenshot();
  });

  await step("after: reloading the conversation brings back all five video tiles", async () => {
    await user.reload();
    await open(world.table.sessionId);
    await user.see({ text: world.table.visibleText }, { timeoutMs: WAIT_MS });
    const reply = await readTiles(world.table.sessionId, TABLE_CLIPS);
    expect(reply.inlinePlayers).toBe(0);
    evidence.recordAssertionEvidence("The saved reply still shows all five thumbnails without inline players", `On-screen tiles: ${reply.tiles.map(tile => tile.label).join(", ")}. Inline players: ${reply.inlinePlayers}.`, reply.tiles.length === 5 && reply.inlinePlayers === 0);
    await user.screenshot();
  });

  await step("after: the video tiles remain in view at 420 px without horizontal overflow", async () => {
    await user.resizeViewport({ width: 420, height: 1200, deviceScaleFactor: 1 });
    await user.see(FIRST_TILE, { timeoutMs: WAIT_MS });
    const reply = await readTiles(world.table.sessionId, TABLE_CLIPS);
    expect(reply.viewportWidth).toBe(420);
    expect(reply.pageOverflow).toBe(0);
    expect(reply.threadOverflow).toBe(0);
    expect(reply.tilesOverflow).toBe(0);
    expect(reply.tiles.every(tile => tile.fitsHorizontally)).toBe(true);
    evidence.recordAssertionEvidence("The reader can see every tile without scrolling sideways", `Viewport: ${reply.viewportWidth} px. On-screen tiles: ${reply.tiles.length}. Horizontal overflow — page: ${reply.pageOverflow} px, conversation: ${reply.threadOverflow} px, tiles: ${reply.tilesOverflow} px.`, reply.tiles.length === 5 && reply.pageOverflow === 0 && reply.threadOverflow === 0 && reply.tilesOverflow === 0);
    await user.screenshot();
  });
});
