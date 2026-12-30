const FIRST_LAUNCH_ACTIVITIES = ["composer", "starter", "dialog", "setup", "settings", "other", "still_open", "in_background"] as const;

export type FirstLaunchActivity = (typeof FIRST_LAUNCH_ACTIVITIES)[number];

const WAITING_AFTER_MS = 120_000;

export function isFirstLaunchActivity(value: unknown): value is FirstLaunchActivity {
  return FIRST_LAUNCH_ACTIVITIES.some((activity) => activity === value);
}

function activityFor(target: EventTarget | null): FirstLaunchActivity {
  const element = target instanceof Element ? target : null;
  if (element?.closest('[role="dialog"], [role="alertdialog"], dialog')) return "dialog";
  if (element?.closest("[data-composer-editor]")) return "composer";
  if (element?.closest("[data-empty-suggestions]")) return "starter";
  const path = window.location.hash.startsWith("#/") ? window.location.hash.slice(1) : window.location.pathname;
  if (/^\/(?:welcome|onboarding|signin)(?:[/?]|$)/.test(path)) return "setup";
  if (/^(?:\/workspace\/[^/]+)?\/settings(?:[/?]|$)/.test(path)) return "settings";
  return "other";
}

export function watchFirstLaunchActivity(report: (activity: FirstLaunchActivity) => void, inView: () => boolean): () => void {
  const listening = new AbortController();
  const options = { capture: true, passive: true, signal: listening.signal };
  document.addEventListener("pointerdown", (event) => report(activityFor(event.target)), options);
  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.key === "Shift") return;
    report(activityFor(event.target));
  }, options);
  const waiting = setTimeout(() => report(inView() ? "still_open" : "in_background"), WAITING_AFTER_MS);
  return () => {
    listening.abort();
    clearTimeout(waiting);
  };
}
