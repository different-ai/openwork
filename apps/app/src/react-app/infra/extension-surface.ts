import type { SurfaceHost } from "@openwork/ui/modules";
import { canFloat, openFloatingWindow } from "./floating-window";

export function extensionSurfaceHost(): SurfaceHost | undefined {
  if (!canFloat() || !window.__OPENWORK_ELECTRON__?.floatingSurfaces) return;
  const occupied = new Set<number>();
  return ({ title, width, height }, onClose) => {
    if (!navigator.userActivation?.isActive || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
    const slot = [1, 2, 3].find(id => !occupied.has(id));
    if (!slot) return null;
    occupied.add(slot);
    const result: { container?: HTMLElement } = {};
    const close = openFloatingWindow({
      name: `surface-${slot}`, title: title.slice(0, 100),
      width: Math.max(200, Math.min(640, width)), height: Math.max(48, Math.min(480, height)),
      remember: false,
      onReady: container => { result.container = container; },
      onClosed() { occupied.delete(slot); onClose(); },
    });
    if (!close || !result.container) {
      occupied.delete(slot);
      close?.();
      return null;
    }
    return {
      container: result.container,
      close() { occupied.delete(slot); close(); },
    };
  };
}
