import { activateTarget, closeTarget, connect, debuggerUrlFor, newPageTarget, type Surface } from "@openwork/cdp";
import type { Seed, Place } from "@openwork/env";
import { moduleTeams, type Tree } from "./module-source.ts";

type Address = { surfaceId: string; epoch: string; workspaceId: string };
function selector(address?: Address) {
  return address ? ["--surface", address.surfaceId, "--epoch", address.epoch] : [];
}

export async function moduleWindows(seed: Seed, context: { place: Place }) {
  const world = await moduleTeams(seed, context);
  const { app, uiCLI } = world;
  const { cdpUrl } = app.handle;
  const tabs = new Map<Surface, string>();
  const close = async (tab: Surface) => {
    const id = tabs.get(tab);
    if (!id) return;
    tabs.delete(tab);
    tab.client.close();
    await closeTarget(cdpUrl, id);
  };
  return {
    ...world,
    async open(native = false) {
      const link = new URL(String(await seed.evalIn(app, () => location.href)));
      if (native) link.searchParams.set("openwork-ui", "native");
      const target = await newPageTarget(cdpUrl, link.href);
      const client = await connect(debuggerUrlFor(cdpUrl, target));
      const surface: Surface = { handle: { ...app.handle, name: native ? "recovery" : "second" }, client };
      tabs.set(surface, target.id);
      await client.send("Page.enable");
      return surface;
    },
    activate: (tab: Surface) => activateTarget(cdpUrl, tabs.get(tab) ?? tab.client.targetId ?? ""),
    close,
    async windows(): Promise<Address[]> {
      return (await uiCLI("inspect", "surfaces")).surfaces;
    },
    async inspect(target?: Address, path = "sidebar.top"): Promise<Tree> {
      return uiCLI("inspect", "ui", ...selector(target), "--path", path);
    },
    async previewOn(target: Address, revision: string, edit: object) {
      return uiCLI("preview", "ui", ...selector(target), "--revision", revision, "--edit", JSON.stringify(edit));
    },
    async [Symbol.asyncDispose]() {
      try {
        for (const tab of tabs.keys()) await close(tab);
      } finally { await world[Symbol.asyncDispose](); }
    },
  };
}
