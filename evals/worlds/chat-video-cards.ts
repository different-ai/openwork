import { execFile } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { browserScript, setViewport } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";

const run = promisify(execFile);
const clips = ["blocks-normal", "blocks-quarter", "newborn-normal", "newborn-quarter", "film-final"];

export const videoTurns = {
  table: {
    title: "Finished film", prompt: "Share the finished film and the comparisons.",
    visibleText: "Everything was rendered twice.",
    reply: [
      "**The film is finished and saved.**", "", "### [Watch the final film](reviews/film-final.mp4)", "",
      "| Scene | Normal speed | Quarter speed |", "|---|---|---|",
      "| Newborn | [Watch](reviews/newborn-normal.mp4) | [Watch](reviews/newborn-quarter.mp4) |",
      "| Blocks | [Watch](reviews/blocks-normal.mp4) | [Watch](reviews/blocks-quarter.mp4) |", "",
      "Everything was rendered twice.",
    ].join("\n"),
  },
  sentence: {
    title: "Comparison links", prompt: "Where are the block comparisons?",
    visibleText: "The comparisons are ready: normal speed · quarter speed. The older cut is on the left.",
    reply: "The comparisons are ready: [normal speed](reviews/blocks-normal.mp4) · [quarter speed](reviews/blocks-quarter.mp4). The older cut is on the left.",
  },
  mention: {
    title: "File names only", prompt: "Which file is the newest cut?",
    visibleText: "The newest cut is reviews/film-final.mp4. It replaces reviews/blocks-normal.mp4.",
    reply: "The newest cut is `reviews/film-final.mp4`. It replaces `reviews/blocks-normal.mp4`.",
  },
};

/** Real app and engine with real playable clips; only the model's words are scripted. */
export async function chatVideoCards(seed: Seed) {
  const root = seed.tmpPath("chat-video-cards");
  await mkdir(join(root, "reviews"), { recursive: true });
  const workspacePath = await realpath(root);
  await Promise.all(clips.map((name, index) => run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=4",
    "-vf", `hue=h=${index * 70}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(workspacePath, "reviews", `${name}.mp4`)])));
  const app = await seed.appWeb({ name: "chat-video-cards", workspacePath, engine: "v2", headless: true,  mocks: { agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: Object.values(videoTurns).map(turn => ({
      promptMarker: turn.prompt, latestUserTurn: true, finalReply: turn.reply, steps: [],
    })) }) } });
  await setViewport(app, { width: 1280, height: 1000, deviceScaleFactor: 1 });
  const workspace = await seed.workspace(app, workspacePath);
  const mock = app.mocks.agent;
  if (!mock) throw new Error("The isolated model did not start.");
  await configureProvider(seed, app, workspace.workspaceId, "video-test-provider", "video-test-model", {
    enabled_providers: ["video-test-provider"], model: "video-test-provider/video-test-model",
    provider: { "video-test-provider": {
      npm: "@ai-sdk/openai-compatible", name: "Video test provider",
      options: { baseURL: `${mock.url}/v1`, apiKey: "synthetic-unused" }, models: { "video-test-model": { name: "Video test model" } },
    } },
  }, "v2");
  const add = async (turn: typeof videoTurns.table) => ({ ...turn, ...await seed.session(app, { title: turn.title }) });
  return {
    app, table: await add(videoTurns.table), sentence: await add(videoTurns.sentence), mention: await add(videoTurns.mention),
    measure: (sessionId: string) => seed.evalIn(app, browserScript((id) => {
      const thread = document.querySelector(`[data-session-surface-id="${CSS.escape(id)}"] [data-thread-scroll]`);
      const reply = Array.from(thread?.querySelectorAll('[data-message-role="assistant"]') ?? []).at(-1);
      const select = <T extends HTMLElement>(selector: string) => Array.from(reply?.querySelectorAll<T>(selector) ?? []);
      const viewportWidth = document.documentElement.clientWidth;
      const threadRect = thread?.getBoundingClientRect();
      const visible = (element: HTMLElement) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      const labels = (selector: string) => select(selector).filter(visible).map(element => element.innerText.trim());
      const tiles = select("[data-openwork-media-tile]").map(tile => {
        const frame = tile.querySelector("video");
        const bounds = tile.getBoundingClientRect();
        const rect = frame?.getBoundingClientRect();
        const onScreen = Boolean(frame && rect && rect.width > 0 && rect.height > 0 && visible(frame)
          && tile.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)));
        return {
          label: tile.getAttribute("aria-label"),
          width: frame?.videoWidth ?? 0,
          ready: (frame?.readyState ?? 0) >= HTMLMediaElement.HAVE_CURRENT_DATA,
          onScreen,
          fitsHorizontally: Boolean(threadRect && bounds.width > 0 && bounds.left >= Math.max(0, threadRect.left)
            && bounds.right <= Math.min(viewportWidth, threadRect.right)),
        };
      });
      const overflow = (element: Element | null) => element ? Math.max(0, element.scrollWidth - element.clientWidth) : 0;
      return {
        replyHeight: reply?.getBoundingClientRect().height ?? 0,
        rowHeights: select("table tr").map(row => row.getBoundingClientRect().height),
        tableLinks: labels("table a"),
        headingLinks: labels("h3 a"),
        paragraph: (select("p")[0]?.textContent ?? "").replace(/\s+/g, " ").trim(),
        code: labels("code"),
        inlinePlayers: thread?.querySelectorAll("video[controls]").length ?? 0,
        tiles,
        firstTileFocused: select("[data-openwork-media-tile]")[0] === document.activeElement,
        viewportWidth,
        pageOverflow: overflow(document.documentElement),
        threadOverflow: overflow(thread),
        tilesOverflow: Math.max(0, ...select("[data-openwork-media-tiles]").map(overflow)),
      };
    }, [sessionId])),
    viewer: () => seed.evalIn(app, browserScript(() => {
      const dialog = document.querySelector("[data-openwork-media-viewer]");
      const video = dialog?.querySelector("video");
      const previous = dialog?.querySelector('button[aria-label="Previous"]');
      return {
        open: Boolean(dialog),
        position: dialog?.querySelector('[aria-live="polite"]')?.textContent?.trim() ?? "",
        name: video?.getAttribute("aria-label") ?? "",
        time: video?.currentTime ?? 0,
        controls: video?.controls ?? false,
        previousDisabled: Boolean(previous?.matches(':disabled, [aria-disabled="true"]')),
      };
    }, [])),
  };
}
