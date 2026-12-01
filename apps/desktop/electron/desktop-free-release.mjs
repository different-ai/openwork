const generatedModuleUrl = new URL("./generated/desktop-free-release.mjs", import.meta.url).href;

/**
 * Keep an explicit build-time opt-out effective after installation, without
 * requiring people to set environment variables on every desktop launch.
 * @param {{ appVersion: string; environment?: NodeJS.ProcessEnv; importGenerated?: () => Promise<{ version?: unknown; disabled?: unknown }> }} options
 */
export async function applyDesktopFreeBuildSettings({ appVersion, environment = process.env, importGenerated = () => import(generatedModuleUrl) }) {
  let generated = null;
  try { generated = await importGenerated(); } catch { return false; }
  if (generated?.version !== appVersion || generated.disabled !== true) return false;
  environment.OPENWORK_DISABLE_FREE_INFERENCE = "1";
  return true;
}

export async function loadDesktopFreeReleaseKey(version) {
  if (process.env.OPENWORK_DEV_MODE === "1" && process.env.OPENWORK_DEV_FREE_RELEASE_SECRET) {
    return Buffer.from(process.env.OPENWORK_DEV_FREE_RELEASE_SECRET);
  }
  const generated = await import(generatedModuleUrl).catch(() => null);
  return generated?.version === version && !generated.disabled && generated.tagKey
    ? Buffer.from(generated.tagKey, "base64") : null;
}
