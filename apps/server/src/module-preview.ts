export function modulePreviewMode(env: NodeJS.ProcessEnv, host = env.OPENWORK_HOST) {
  if (env.OPENWORK_DEV_MODE !== "1" || env.VITE_OPENWORK_MODULES_DEV !== "1" ||
      env.OPENWORK_REMOTE_ACCESS !== "0" || env.OPENWORK_HOST !== "127.0.0.1" || host !== "127.0.0.1") return null;
  if (env.VITE_OPENWORK_MODULES_ACCOUNT === "current") return "current";
  return env.VITE_OPENWORK_MODULES_ACCOUNT === undefined ? "offline" : null;
}
