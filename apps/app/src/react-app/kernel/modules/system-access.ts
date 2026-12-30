import type { ComputerPermission, ComputerStatus } from "@openwork/types/desktop-ipc";
import type { ExtensionManifest, MediaFailure } from "@openwork/types/extensions";
import { beginPermissionPrompt, openPermissionGuide } from "./media-consent";

const permissions = new Set<string>(["accessibility", "screenRecording"]);
const denied = (reason: MediaFailure, message: string) => ({ ok: false as const, reason, message });
const revoked = denied("revoked", "The permission request ended.");
const unsupported = denied("unsupported", "Use Computer Use on this Mac to set up this permission.");
const cancelled = denied("cancelled", "Setup closed. This does not change permissions you granted in System Settings.");

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

function localHelper(status: ComputerStatus) {
  return status.enabled && status.placement === "local" && status.entry.ours && status.permissions &&
    (status.readiness === "ready" || status.readiness === "setup-required");
}

export function systemAccess(name: string, purposes: NonNullable<ExtensionManifest["systemPermissions"]>,
  current: () => boolean, lifetime: AbortSignal, openGuide = openPermissionGuide, wait = pause) {
  const declared = (permission: ComputerPermission) => typeof permission === "string" && Object.hasOwn(purposes, permission) && permissions.has(permission);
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
    let guide: ReturnType<typeof openPermissionGuide> | undefined;
    const dismiss = async () => {
      const id = setupId;
      setupId = undefined;
      if (id) await invoke("computerDismissSetup", id).catch(() => {});
    };
    const openSettings = async () => { setupId = (await invoke("computerSetup", permission, "single")).setupId; };
    let opening = Promise.resolve();
    try {
      const before = await invoke("computerStatus");
      if (!live()) return revoked;
      if (!localHelper(before)) return unsupported;
      if (before.permissions?.[permission] === true) return { ok: true as const };
      const shown = openGuide({ name, purpose, permission, helper: before.entry.name, reopen: () => {
        opening = opening.then(dismiss).then(() => shown.closed.aborted ? undefined : openSettings()).catch(() => {});
      } }, signal);
      guide = shown;
      if (!await shown.started) return live() ? cancelled : revoked;
      if (!live()) return revoked;
      shown.show("waiting");
      await openSettings();
      while (live() && !shown.closed.aborted) {
        const status = await invoke("computerStatus");
        if (!live()) return revoked;
        if (status.placement !== "local" || status.targetId !== before.targetId || status.entry.name !== before.entry.name) return unsupported;
        if (localHelper(status) && status.permissions?.[permission] === true) {
          shown.show("on");
          await wait(700);
          return live() ? { ok: true as const } : revoked;
        }
        await wait(1000);
      }
      return live() ? cancelled : revoked;
    } catch {
      return live() ? denied("unavailable", "Could not verify this permission. Check Settings → Computer Use in OpenWork.") : revoked;
    } finally {
      guide?.close();
      await opening;
      await dismiss();
      finish();
    }
  }
  return Object.freeze({ available, request });
}
