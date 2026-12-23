import { defineConfig } from "tsup"

export default defineConfig({
  clean: true,
  dts: false,
  entry: {
    delivery: "src/delivery.ts",
    index: "src/index.ts",
    "templates/index": "src/templates/index.ts",
  },
  format: ["esm"],
  target: "es2022",
})
