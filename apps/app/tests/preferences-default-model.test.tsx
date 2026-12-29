import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { PreferencesViewProps } from "../src/react-app/domains/settings/pages/preferences-view";

GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { PreferencesView } = await import("../src/react-app/domains/settings/pages/preferences-view");
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  await GlobalRegistrator.unregister();
});

const noop = () => {};
const props: PreferencesViewProps = {
  busy: false,
  showThinking: false,
  onToggleShowThinking: noop,
  autoCompactContext: false,
  autoCompactContextBusy: false,
  onToggleAutoCompactContext: noop,
  analyticsEnabled: false,
  onToggleAnalytics: noop,
  followUpDefault: "queue",
  onFollowUpDefaultChange: noop,
  keepAwake: false,
  onToggleKeepAwake: noop,
  desktopNotifications: "important",
  onDesktopNotificationsChange: noop,
  linkOpenDestination: "openwork",
  onLinkOpenDestinationChange: noop,
};

async function view(changes: Partial<PreferencesViewProps>, check: (container: HTMLElement) => Promise<void>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<PreferencesView {...props} {...changes} />));
    await check(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

test("Preferences shows the default model and opens the picker to change it", async () => {
  let opened = 0;
  await view({ defaultModel: { label: "GPT Example · High", onChange: () => { opened++; } } }, async (container) => {
    const change = container.querySelector<HTMLButtonElement>('button[aria-label="Change default model: GPT Example · High"]');
    expect(change?.textContent).toBe("GPT Example · High");
    await act(async () => change?.click());
    expect(opened).toBe(1);
  });
});

test("Preferences leaves the default model to the project page in the Projects layout", async () => {
  await view({}, async (container) => {
    expect(container.textContent).toContain("Show model reasoning");
    expect(container.querySelector('button[aria-label^="Change default model"]')).toBeNull();
  });
});
