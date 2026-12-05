import { readFile } from "node:fs/promises";

export const UPDATE_POLICY_UNREADABLE_MESSAGE = "OpenWork couldn’t read this device’s update policy. Contact your IT administrator.";
export const UPDATE_POLICY_READ_ERROR_MESSAGE = "Couldn’t verify this device’s update policy. OpenWork will try again.";
export const UPDATE_POLICY_PENDING_MESSAGE = "Updates will be available after your organization is connected";

/**
 * Device settings are authoritative even when they explicitly enable updates.
 * @returns {{ managed: boolean, pending: boolean, policySource: "device" | "den" | null, policyReadError?: "timeout" | "unreadable" }}
 */
export function resolveUpdatePolicy(device, denMode, distribution, grace = false) {
  if (device?.policyReadError) return { managed: false, pending: false, policySource: null, policyReadError: device.policyReadError };
  if (device?.managed === true) return { managed: true, pending: false, policySource: "device" };
  if (device?.mode === "in_app" && device.source) return { managed: false, pending: false, policySource: "device" };
  if (denMode === "managed" || denMode === "in_app") return { managed: denMode === "managed", pending: false, policySource: "den" };
  return { managed: false, pending: distribution === "enterprise" && !grace, policySource: null };
}

/** @param {{ readDevice: () => { managed: boolean, mode?: string, source?: string | null, policyReadError?: "timeout" | "unreadable" } | null | Promise<{ managed: boolean, mode?: string, source?: string | null, policyReadError?: "timeout" | "unreadable" } | null>, readDen: (refresh: boolean) => string | null | Promise<string | null>, distribution: string, allowsGrace?: () => boolean }} options */
export function createUpdatePolicyReader({ readDevice, readDen, distribution, allowsGrace = () => false }) {
  return async (refresh = false) => {
    const device = await Promise.resolve().then(readDevice).catch(() => {
      console.warn("[managed-updates] blocking updates: device policy could not be read");
      return /** @type {const} */ ({ managed: true, mode: "managed", source: null, policyReadError: "unreadable" });
    });
    if (device?.policyReadError || device?.managed || (device?.mode === "in_app" && device.source)) return resolveUpdatePolicy(device, null, distribution);
    const mode = await Promise.resolve().then(() => readDen(refresh)).catch(() => null);
    return resolveUpdatePolicy(device, mode, distribution, mode == null && allowsGrace());
  };
}

export async function readDesktopUpdateMode({ server, runtimeDb, origin, refresh = false }) {
  const token = server.clientToken ?? server.ownerToken;
  if (server.baseUrl && token) {
    const query = new URLSearchParams({ origin: origin ?? "", ...(refresh ? { refresh: "1" } : {}) });
    try {
      const response = await fetch(`${server.baseUrl}/managed-policy/desktop-update-mode?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(refresh ? 2_000 : 750),
      });
      if (response.ok) {
        const mode = (await response.json())?.mode;
        if (mode === null || mode === "managed" || mode === "in_app") return mode;
      }
    } catch {
      return readCachedDesktopUpdateMode(runtimeDb, origin);
    }
  }
  return readCachedDesktopUpdateMode(runtimeDb, origin);
}

export async function readCachedDesktopUpdateMode(runtimeDb, origin) {
  try {
    const entry = JSON.parse(await readFile(`${runtimeDb}.desktop-update-mode.json`, "utf8"));
    if (entry?.origin !== origin || !entry.organizationId || !entry.memberId) return null;
    if (entry.mode === "managed") return "managed";
    return entry.mode === "in_app" && entry.verified === true ? "in_app" : null;
  } catch {
    return null;
  }
}
