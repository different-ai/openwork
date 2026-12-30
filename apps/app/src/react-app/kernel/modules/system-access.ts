import type { ComputerPermission, ComputerStatus } from "@openwork/types/desktop-ipc";
import type { ExtensionManifest, MediaFailure } from "@openwork/types/extensions";
import { beginPermissionPrompt, confirmMedia } from "./media-consent";

const labels = { accessibility: "Accessibility", screenRecording: "Screen Recording" };
const denied = (reason: MediaFailure, message: string) => ({ ok: false as const, reason, message });
const revoked = denied("revoked", "The permission request ended.");
const unsupported = denied("unsupported", "Use Computer Use on this Mac to set up this permission.");
const cancelled = denied("cancelled", "Setup closed. This does not change permissions you granted in System Settings.");

function localHelper(status: ComputerStatus) {
  return status.enabled && status.placement === "local" && status.entry.ours && status.permissions &&
    (status.readiness === "ready" || status.readiness === "setup-required");
}

export function systemAccess(name: string, purposes: NonNullable<ExtensionManifest["systemPermissions"]>,
  current: () => boolean, lifetime: AbortSignal, confirm = confirmMedia) {
  const declared = (permission: ComputerPermission) => typeof permission === "string" && Object.hasOwn(purposes, permission) && Object.hasOwn(labels, permission);
  const available = (permission: ComputerPermission) => declared(permission) && !lifetime.aborted && current() &&
    window.__OPENWORK_ELECTRON__?.meta?.platform === "darwin" && !!window.__OPENWORK_ELECTRON__?.invokeDesktop;
  async function request(permission: ComputerPermission, options?: { signal?: AbortSignal }) {
    if (!declared(permission)) return denied("undeclared", "This extension did not declare that permission.");
    const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
    const live = () => !signal.aborted && current();
    if (!live()) return revoked;
    const invoke = window.__OPENWORK_ELECTRON__?.invokeDesktop;
    const purpose = purposes[permission];
    if (!purpose || !available(permission) || !invoke) return unsupported;
    if (!navigator.userActivation?.isActive || document.hidden) return denied("gesture", "Start permission setup from OpenWork.");
    const finish = beginPermissionPrompt();
    if (!finish) return denied("busy", "Finish the current permission request first.");
    let setupId: string | undefined;
    try {
      const before = await invoke("computerStatus");
      if (!live()) return revoked;
      if (!localHelper(before)) return unsupported;
      const label = labels[permission];
      const helper = before.entry.name;
      const configured = before.permissions?.[permission] === true;
      const accepted = await confirm({ source: "system", name, purpose,
        title: `${name} requests ${label} setup`, action: configured ? "Verify access" : "Open setup",
        detail: `${label} applies to ${helper} until you disable it in System Settings. The extension receives only a setup result, not control of your Mac.`,
      }, signal);
      if (!live()) return revoked;
      if (!accepted) return cancelled;
      if (!navigator.userActivation.isActive || document.hidden) return denied("gesture", "Return to OpenWork to continue.");
      if (!configured) {
        const opened = await invoke("computerSetup", permission, "single");
        setupId = opened.setupId;
        if (!setupId) return unsupported;
      }
      let check = configured;
      while (live()) {
        if (!check) {
          const again = await confirm({ source: "system", name, title: `Check ${label} for ${name}`, action: "Check again",
            purpose: `In System Settings → Privacy & Security → ${label}, enable ${helper}.`,
            detail: "Return here after switching it on. Opening Settings alone does not grant access.",
          }, signal);
          if (!live()) return revoked;
          if (!again) return cancelled;
        }
        const status = await invoke("computerStatus");
        if (!live()) return revoked;
        if (!localHelper(status) || status.targetId !== before.targetId || status.entry.name !== helper) return unsupported;
        if (status.permissions?.[permission] === true) return { ok: true as const };
        check = false;
      }
      return revoked;
    } catch {
      return live() ? denied("unavailable", "Could not verify this permission. Check Settings → Computer Use in OpenWork.") : revoked;
    } finally {
      if (setupId) await invoke("computerDismissSetup", setupId).catch(() => {});
      finish();
    }
  }
  return Object.freeze({ available, request });
}
