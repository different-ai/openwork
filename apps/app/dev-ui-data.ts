import { readFile } from "node:fs/promises";
import type { Plugin } from "vite";
import { acceptUiData, type UiData } from "../../packages/ui/src/react/modules/ui-data";

export function localUiDataFile(file: string) {
  let current: UiData | undefined;
  return async () => {
    const raw = await readFile(file, "utf8");
    if (raw.length > 4096) throw new Error("Keep the UI data file under 4 KiB.");
    current = acceptUiData(current, JSON.parse(raw));
    return current;
  };
}

export function devUiData(file: string): Plugin {
  const read = localUiDataFile(file);
  return {
    name: "openwork-local-ui-data",
    configureServer(server) {
      server.middlewares.use("/__openwork_ui_data", async (_request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.setHeader("Cache-Control", "no-store");
        try {
          response.end(JSON.stringify(await read()));
        } catch {
          response.statusCode = 422;
          response.end(JSON.stringify({ error: "Check the local UI data file." }));
        }
      });
    },
  };
}
