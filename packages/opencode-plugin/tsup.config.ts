import { defineConfig } from "tsup"

export default defineConfig({
  clean: true,
  dts: { entry: { server: "src/server.ts" } },
  entry: { server: "src/server.ts", tui: "src/tui.ts" },
  external: ["@opentui/core", "solid-js"],
  format: ["esm"],
  platform: "node",
  target: "node20",
})
