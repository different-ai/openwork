import config from "./vitest.config";

export default {
  ...config,
  test: {
    ...config.test,
    include: ["tests/composer-paste-links/browser-smoke.e2e.test.ts"],
    exclude: [],
    setupFiles: [],
    testTimeout: 90_000,
  },
};
