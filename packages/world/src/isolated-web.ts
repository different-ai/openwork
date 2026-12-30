import { join } from "node:path";

export function isolatedWebEnvironment(root: string, v2: boolean): NodeJS.ProcessEnv {
  const home = join(root, "home");
  const data = join(root, "data");
  const config = join(root, "config");
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CACHE_HOME: join(root, "cache"),
    OPENWORK_VITE_CACHE_DIR: join(root, "cache", "vite"),
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    XDG_STATE_HOME: join(root, "state"),
    OPENWORK_DATA_DIR: join(data, "openwork"),
    OPENWORK_ENV_STORE: join(config, "openwork", "env.json"),
    OPENWORK_SERVER_STATE_PATH: join(data, "openwork", "server-state.json"),
    OPENWORK_SERVER_TOKEN_STORE_PATH: join(data, "openwork", "server-tokens.json"),
    OPENCODE_CONFIG_DIR: join(config, "opencode"),
    OPENCODE_DB: join(data, "opencode", "opencode.db"),
    OPENWORK_DEV_HEADLESS_WEB_DEN_PROXY: "0",
    OPENWORK_ENGINE_V2_PREVIEW: v2 ? "1" : "0",
    OPENWORK_PORT: "0",
    OPENWORK_WEB_PORT: "0",
    OPENWORK_REMOTE_ACCESS: "0",
    HOST: "127.0.0.1",
    VITE_HOST: "127.0.0.1",
    VITE_DISABLE_OPENWORK_MODELS: "1",
    VITE_OPENWORK_POSTHOG_KEY: "",
    VITE_OPENWORK_SENTRY_DSN: "",
    NO_PROXY: "127.0.0.1,localhost",
  };
}
