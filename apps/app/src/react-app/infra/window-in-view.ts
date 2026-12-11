import { focusManager } from "@tanstack/react-query";

function desktopWindowInView() {
  return typeof window === "undefined" ? undefined : window.__OPENWORK_ELECTRON__?.windowInView;
}

export function isWindowInView(): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  return desktopWindowInView()?.get?.() !== false;
}

export function subscribeWindowInView(listener: (inView: boolean) => void): () => void {
  if (typeof document === "undefined") return () => {};
  let last = isWindowInView();
  const notify = () => {
    const next = isWindowInView();
    if (next === last) return;
    last = next;
    listener(next);
  };
  document.addEventListener("visibilitychange", notify);
  const stopDesktop = desktopWindowInView()?.onChange?.(notify);
  return () => {
    document.removeEventListener("visibilitychange", notify);
    stopDesktop?.();
  };
}

export function pauseQueryPollingOutOfView(): void {
  if (!desktopWindowInView()?.onChange) return;
  focusManager.setEventListener((setFocused) => {
    if (focusManager.isFocused() !== isWindowInView()) setFocused(isWindowInView());
    return subscribeWindowInView(setFocused);
  });
}
