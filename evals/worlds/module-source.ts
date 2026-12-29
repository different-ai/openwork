import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as capture } from "node:timers/promises";
import { browserScript, callFunctionOnSurface, clickAt } from "@openwork/cdp";
import type { Place, Seed } from "@openwork/env";
import { demoBoard } from "../../examples/modules/composition/adapters/board.mjs";
import { demoModel } from "../../examples/modules/composition/adapters/demo-model.mjs";
import { atelier, functions, planner, sample, setup, teams } from "../../examples/modules/composition/test/setup.mjs";
import { previewWorkspace } from "./local-module-preview.ts";
import { speechSample } from "./module-speech.ts";

export type InspectedNode = {
  id: string; owner: string; children: InspectedNode[]; visible: boolean; mounted: boolean; label?: string;
  order: number; configured: boolean; instances: number; failures?: number; effective?: string;
  props: Record<string, string>; owners: Record<string, string>; displaced: Record<string, string>;
};
export type Tree = {
  tree: InspectedNode; revision: string; provider: string | null;
  state: { recording: boolean; app: { id: string; version: string }; workspaceId: string; services?: Record<string, string[]> };
  items: { id: string; target: string; owner: string; enabled: boolean }[];
  choices: { target: string; conflict: boolean; selected: string; candidates: { owner: string; value: string; visible: boolean }[] }[];
  sources: { id: string; permissions: string[] }[];
  decisions: { disabled: string[]; choose: Record<string, string> };
  preview: { target: string; before: string | null; after: string | null }[] | null;
};

export function moduleFunctions(seed: Seed, context: { place: Place }) {
  return moduleSource(seed, context, functions);
}

export function moduleBoard(seed: Seed, context: { place: Place }) {
  return moduleSource(seed, context, planner);
}

export function moduleAtelier(seed: Seed, context: { place: Place }) {
  return moduleSource(seed, context, atelier);
}

export function moduleTeams(seed: Seed, context: { place: Place }) {
  return moduleSource(seed, context, teams);
}

export async function moduleSource(seed: Seed, { place }: { place: Place }, deployment = sample) {
  if (place.kind !== "local") throw new Error("Use local fake media.");
  const cleanup = new AsyncDisposableStack();
  try {
    const { speech, wav } = await speechSample(cleanup);
    const services = await setup(deployment === planner ? { board: demoBoard({ writable: true }) }
      : deployment === functions ? { inference: demoModel }
      : speech ? { speech } : { fixture: async () => ({ text: "Send the project notes tomorrow morning." }) }, deployment);
    cleanup.defer(services.close);
    const workspace = await previewWorkspace(seed, { binding: "[]", correctors: "[]", wav }, undefined, services.env);
    return {
      ...workspace, clips: services.clips, usage: services.usage, invoke: services.invoke, revoke: services.revoke, restrictBoard: services.restrictBoard,
      mode: speech ? "Local Whisper" : "Protocol fixture",
      recordSample: () => capture(speech ? 6_500 : 400),
      inspectUI: () => workspace.inspect("modules.ui.inspect") as Promise<Tree>,
      async archive(name: "office" | "recording" | "preview" | "conflict" | "chosen" | "selective-undo" | "field" | "restored" | "metering" | `teams-${string}` | `atelier-${string}` | `board-${string}` | `functions-${string}`, data?: unknown) {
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
