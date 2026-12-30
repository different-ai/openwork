import { execFile } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { browserScript, setViewport } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";

const run = promisify(execFile);
const FRAMES = 30;
const frame = (index: number) => `frames/frame-${String(index).padStart(2, "0")}.png`;
const frames = (count: number) => Array.from({ length: count }, (_, index) => frame(index + 1));

/** Real app and engine reading real images; only the model's words and choice of steps are scripted. */
export async function chatImages(seed: Seed) {
  const root = seed.tmpPath("chat-images");
  await mkdir(join(root, "frames"), { recursive: true });
  const workspacePath = await realpath(root);
  await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=640x360:rate=1:duration=${FRAMES}`, "-vf", "hue=h=12*n", "-start_number", "1", join(workspacePath, "frames", "frame-%02d.png")]);
  const read = (path: string) => ({ tool: "read", arguments: { filePath: join(workspacePath, path), path: join(workspacePath, path) } });
  const turns = {
    many: { title: "Review thirty frames", prompt: "Look at all thirty frames.", reply: "All thirty frames look fine.", steps: frames(FRAMES).map(read) },
    share: { title: "Pick two frames", prompt: "Look at eight frames and share the best two.", reply: `Here are the best two.\n\n![Frame 2](${frame(2)})\n\n![Frame 5](${frame(5)})`, steps: frames(8).map(read) },
    gallery: { title: "Show eight frames", prompt: "Show me all eight frames.", reply: `All eight, in order.\n\n${frames(8).map((path, index) => `![Frame ${index + 1}](${path})`).join("\n\n")}`, steps: [] },
    again: { title: "Recheck a frame", prompt: "Compare the frames in this order.", reply: "The first frame matches itself.", steps: [frame(1), frame(2), frame(1)].map(read) },
    linked: { title: "Link two frames", prompt: "Link the two frames.", reply: `The files are [the opening](${frame(1)}) and [the ending](${frame(8)}), next to \`${frame(3)}\`.`, steps: [] },
  };
  const app = await seed.appWeb({ name: "chat-images", workspacePath, engine: "v2", headless: true, mocks: { agent: seed.mock({ isolatedProcessEnv: true,
    agentWorkloads: Object.values(turns).map(turn => ({ promptMarker: turn.prompt, finalReply: turn.reply, steps: turn.steps })) }) } });
  await setViewport(app, { width: 1280, height: 1000, deviceScaleFactor: 1 });
  const workspace = await seed.workspace(app, workspacePath);
  const mock = app.mocks.agent;
  if (!mock) throw new Error("The isolated model did not start.");
  await configureProvider(seed, app, workspace.workspaceId, "image-test-provider", "image-test-model", {
    enabled_providers: ["image-test-provider"], model: "image-test-provider/image-test-model", permission: { read: "allow" },
    provider: { "image-test-provider": {
      npm: "@ai-sdk/openai-compatible", name: "Image test provider", options: { baseURL: `${mock.url}/v1`, apiKey: "synthetic-unused" },
      models: { "image-test-model": { name: "Image test model", attachment: true, modalities: { input: ["text", "image"], output: ["text"] } } },
    } },
  }, "v2");
  const add = async (turn: typeof turns.many) => ({ ...turn, ...await seed.session(app, { title: turn.title }) });
  return {
    app, many: await add(turns.many), share: await add(turns.share), gallery: await add(turns.gallery), again: await add(turns.again), linked: await add(turns.linked),
    resize: (width: number, height: number) => setViewport(app, { width, height, deviceScaleFactor: 1 }),
    /** What the conversation takes up on screen and which images a person can see in it. */
    measure: (sessionId: string) => seed.evalIn(app, browserScript((id) => {
      const thread = document.querySelector(`[data-session-surface-id="${CSS.escape(id)}"] [data-thread-scroll]`);
      const shown = (selector: string) => Array.from(thread?.querySelectorAll<HTMLElement>(selector) ?? []).filter(element => element.getClientRects().length > 0);
      const large = shown("img").filter((image): image is HTMLImageElement => image instanceof HTMLImageElement && image.naturalWidth >= 300 && image.getBoundingClientRect().width >= 100);
      const list = thread?.querySelector("[data-thread-history-complete]") ?? thread;
      return {
        height: Math.round(shown("[data-message-id], [data-testid=completed-work-rail]").reduce((bottom, element) => Math.max(bottom, element.getBoundingClientRect().bottom), 0)
          - Math.min(...shown("[data-message-id]").map(element => element.getBoundingClientRect().top))),
        prose: shown("[data-assistant-reply-prose]").map(element => element.innerText.trim()).join("\n"),
        large: large.map(image => ({ name: image.alt || image.closest("button")?.getAttribute("aria-label") || "", top: Math.round(image.getBoundingClientRect().top) })),
        thumbnails: shown("[data-image-thumbnail]").map(element => element.getAttribute("aria-label") ?? ""),
        strip: shown("[data-image-strip]").map(element => element.innerText.trim()).join("|"),
        focused: document.activeElement?.getAttribute("aria-label") ?? "",
        overflow: list ? Math.max(0, list.scrollWidth - list.clientWidth) : 0,
      };
    }, [sessionId])),
    viewer: () => seed.evalIn(app, browserScript(() => {
      const dialog = document.querySelector("[data-openwork-media-viewer]");
      const image = dialog?.querySelector("img");
      const button = (name: string) => Boolean(dialog?.querySelector(`button[aria-label="${name}"]`)?.matches(':disabled, [aria-disabled="true"]'));
      return {
        open: Boolean(dialog), name: image?.alt ?? "", drawn: (image?.naturalWidth ?? 0) > 0, position: dialog?.querySelector('[aria-live="polite"]')?.textContent?.trim() ?? "",
        download: dialog?.querySelector("a[download]")?.getAttribute("download") ?? "", atStart: button("Previous"), atEnd: button("Next"),
      };
    }, [])),
  };
}
