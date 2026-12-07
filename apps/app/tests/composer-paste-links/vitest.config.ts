import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const app = new URL("../../", import.meta.url);
const requireApp = createRequire(new URL("package.json", app));

export default {
  root: fileURLToPath(app),
  esbuild: { jsx: "automatic", jsxImportSource: "react" },
  resolve: {
    conditions: ["development"],
    alias: [
      { find: /^@\//, replacement: fileURLToPath(new URL("src/", app)) },
      { find: /^vitest$/, replacement: fileURLToPath(new URL("../../../../evals/node_modules/vitest/dist/index.js", import.meta.url)) },
      { find: /^@openwork\/testkit$/, replacement: fileURLToPath(new URL("../../../../evals/packages/testkit/src/index.ts", import.meta.url)) },
      ...["react", "react/jsx-runtime", "react-dom", "react-dom/client", "lexical", "@tanstack/react-query", "@happy-dom/global-registrator"].map((name) => ({ find: new RegExp(`^${name}$`), replacement: name === "lexical" ? requireApp.resolve(name).replace(/\.js$/, ".mjs") : requireApp.resolve(name) })),
    ],
  },
  test: {
    include: ["tests/composer-paste-links/*.test.ts"],
    exclude: ["**/*.e2e.test.ts"],
    setupFiles: ["tests/composer-paste-links/setup.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30_000,
  },
};
