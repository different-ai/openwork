import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as capture } from "node:timers/promises";
import { browserScript, callFunctionOnSurface, clickAt } from "@openwork/cdp";
import type { Place, Seed } from "@openwork/env";
import { setup } from "../../examples/modules/composition/test/setup.mjs";
import { previewWorkspace } from "./local-module-preview.ts";
import { speechSample } from "./module-speech.ts";

type Node = {
  id: string; owner: string; children: Node[]; visible: boolean; mounted: boolean; label?: string;
  props: Record<string, string>; owners: Record<string, string>; displaced: Record<string, string>;
};
type Tree = { tree: Node; revision: string; provider: string | null; state: { recording: boolean; app: { id: string } };
  choices: { target: string; conflict: boolean }[] };

export async function moduleSource(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local") throw new Error("Use local fake media.");
  const cleanup = new AsyncDisposableStack();
  try {
    const { speech, wav } = await speechSample(cleanup);
    const services = await setup(speech ? { speech } : { fixture: async () => ({ text: "Send the project notes tomorrow morning." }) });
    cleanup.defer(services.close);
    const workspace = await previewWorkspace(seed, { binding: "[]", correctors: "[]", wav }, undefined, services.env);
    return {
      ...workspace, clips: services.clips, usage: services.usage, invoke: services.invoke, revoke: services.revoke,
      mode: speech ? "Local Whisper" : "Protocol fixture",
      recordSample: () => capture(speech ? 6_500 : 400),
      inspectUI: () => workspace.inspect("modules.ui.inspect") as Promise<Tree>,
      async archive(name: "office" | "recording" | "preview" | "conflict" | "chosen" | "selective-undo" | "field" | "restored" | "metering", data?: unknown) {
        const folder = process.env.OPENWORK_COMPOSITION_EVIDENCE;
        if (!folder) return;
        const snapshot = data ?? await workspace.inspectCLI();
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, name + ".json"), JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
      },
      async recorderClick(label: string) {
        const point = await callFunctionOnSurface(workspace.app, (text: string) => {
          const root = document.querySelector("[data-source-page] > div")?.shadowRoot;
          const element = Array.from(root?.querySelectorAll("button,a") ?? []).find(item => item.textContent?.trim() === text);
          if (!root || !element || element.matches(":disabled,[hidden]")) return null;
          const box = element.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          return root.elementFromPoint(x, y) === element ? { x, y } : null;
        }, [label]);
        if (!point) throw new Error("Daybook control is unavailable: " + label);
        await clickAt(workspace.app, point);
      },
      recorder: () => seed.evalIn(workspace.app, browserScript(() => {
        const root = document.querySelector("[data-source-page] > div")?.shadowRoot;
        return {
          path: location.pathname, ready: root?.getElementById("transcribe")?.hidden === false,
          clip: !(root?.getElementById("transcribe") as HTMLButtonElement | null)?.disabled,
          status: root?.getElementById("status")?.textContent,
          note: (root?.getElementById("note") as HTMLTextAreaElement | null)?.value,
          saved: root?.getElementById("saved")?.textContent,
          error: root?.querySelector("[role=alert]")?.textContent,
        };
      }, [])),
      async [Symbol.asyncDispose]() { await cleanup.disposeAsync(); },
    };
  } catch (error) { await cleanup.disposeAsync(); throw error; }
}
