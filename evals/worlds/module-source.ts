import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { setTimeout as capture } from "node:timers/promises";
import { browserScript, callFunctionOnSurface, clickAt } from "@openwork/cdp";
import type { Place, Seed } from "@openwork/env";
import { setup } from "../../examples/modules/composition/test/setup.mjs";
import { previewWorkspace } from "./local-module-preview.ts";

type Node = {
  id: string; owner: string; children: Node[]; visible: boolean; mounted: boolean; label?: string;
  props: Record<string, string>; owners: Record<string, string>; displaced: Record<string, string>;
};
type Tree = { tree: Node; revision: string; provider: string | null; state: { recording: boolean; app: { id: string } };
  choices: { target: string; conflict: boolean }[] };

export async function moduleSource(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local") throw new Error("Use local fake media.");
  const cleanup = new AsyncDisposableStack();
  const python = process.env.OPENWORK_TEST_WHISPER_PYTHON;
  const wav = process.env.OPENWORK_TEST_SPEECH_WAV;
  if (!!python !== !!wav) throw new Error("Set both the Python and test WAV paths.");
  try {
    let speech;
    if (python) {
      const token = crypto.randomUUID();
      const child = spawn(python, [fileURLToPath(new URL("../../examples/modules/local-speech/provider.py", import.meta.url))], {
        env: { ...process.env, SPEECH_TOKEN: token, SPEECH_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
      });
      cleanup.defer(() => { child.kill(); });
      const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(30_000) });
      speech = { token, port: JSON.parse(String(ready)).port };
    }
    const services = await setup(speech ? { speech } : { fixture: async () => ({ text: "Send the project notes tomorrow morning." }) });
    cleanup.defer(services.close);
    const workspace = await previewWorkspace(seed, { binding: "[]", correctors: "[]", wav: wav || true }, undefined, services.env);
    return {
      ...workspace, clips: services.clips, usage: services.usage, invoke: services.invoke, revoke: services.revoke,
      mode: speech ? "Local Whisper" : "Protocol fixture",
      recordSample: () => capture(wav ? 6_500 : 400),
      inspectUI: () => workspace.inspect("modules.ui.inspect") as Promise<Tree>,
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
