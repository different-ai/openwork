import { mkdir, mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Seed } from "@openwork/env";
import { previewWorkspace } from "./local-module-preview.ts";

export async function quietUiData(seed: Seed) {
  const root = await mkdtempDisposable(join(tmpdir(), "openwork-quiet-"));
  try {
    const file = join(root.path, "quiet.json");
    const example = JSON.parse(await readFile(new URL("../../examples/modules/composition/quiet.json", import.meta.url), "utf8"));
    const change = async (revision: number, results: "all" | "hideSuccessfulReads" | null) =>
      writeFile(file, JSON.stringify({ ...example, revision, release: results && {
        ...example.release, settings: { "tools.group.results": results },
      } }));
    await change(1, "all");
    const folder = join(await realpath(root.path), "notes");
    await mkdir(folder);
    const brief = join(folder, "brief.md");
    await writeFile(brief, "Keep the introduction short.");
    const preview = await previewWorkspace(seed, undefined, undefined, {
      OPENWORK_UI_DATA: file, OPENWORK_DEV_HEADLESS_WEB_DEN_PROXY: "0",
    }, { workspace: folder, reads: [brief, join(folder, "missing.md")] });
    return {
      ...preview, change,
      inspectGroup: () => preview.uiCLI("inspect", "ui", "--path", "tools.group"),
      focus: () => seed.evalIn(preview.app, () => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable),
      async [Symbol.asyncDispose]() { await root.remove(); },
    };
  } catch (error) {
    await root.remove();
    throw error;
  }
}
