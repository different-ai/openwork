import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const UPDATE_GRACE_FILENAME = "desktop-update-grace.json";

function eligibleActivation(activation, webOrigin, apiOrigin, buildTime) {
  const stamp = activation?.activatedAt;
  if (typeof stamp !== "string") return null;
  const time = Date.parse(stamp);
  if (!Number.isFinite(buildTime) || !Number.isFinite(time) || new Date(time).toISOString() !== stamp || time >= buildTime) return null;
  try {
    return apiOrigin && new URL(activation.denBaseUrl).origin === webOrigin ? { stamp, webOrigin, apiOrigin } : null;
  } catch {
    return null;
  }
}

/** @param {string} file @param {string | null} [buildEpoch] @param {(message: string) => void} [warn] */
export function createUpdateGraceStore(file, buildEpoch = null, warn = console.warn) {
  const buildTime = typeof buildEpoch === "string" ? Date.parse(buildEpoch) : NaN;
  const cutoff = Number.isFinite(buildTime) && new Date(buildTime).toISOString() === buildEpoch ? buildTime : NaN;
  /** @type {ReturnType<typeof eligibleActivation>} */
  let granted = null;
  /** @type {Promise<void> | undefined} */
  let consuming;
  return {
    async initialize(activation, webOrigin, apiOrigin) {
      if (!Number.isFinite(cutoff)) warn("[updater] Packaged build time is missing or invalid; activation grace is unavailable.");
      const eligible = eligibleActivation(activation, webOrigin, apiOrigin, cutoff);
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, JSON.stringify(eligible), { flag: "wx", mode: 0o600 }).catch(error => {
          if (error?.code !== "EEXIST") throw error;
        });
        const decision = JSON.parse(await readFile(file, "utf8"));
        granted = eligible && decision?.stamp === eligible.stamp && decision?.webOrigin === eligible.webOrigin && decision?.apiOrigin === eligible.apiOrigin ? eligible : null;
      } catch {
        granted = null;
      }
    },
    allows(activation, webOrigin, apiOrigin) {
      const eligible = eligibleActivation(activation, webOrigin, apiOrigin, cutoff);
      return granted !== null && eligible !== null && granted.stamp === eligible.stamp
        && granted.webOrigin === eligible.webOrigin && granted.apiOrigin === eligible.apiOrigin;
    },
    async consume() {
      if (consuming) return consuming;
      if (!granted) return;
      granted = null;
      consuming = writeFile(`${file}.tmp`, "null", { mode: 0o600 }).then(() => rename(`${file}.tmp`, file));
      return consuming;
    },
  };
}
