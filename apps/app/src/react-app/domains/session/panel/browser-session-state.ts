import { activeBrowserTabIdForSession, browserTabsForSession, type BrowserPanelTab, type BrowserStatePayload } from "@openwork/browser-tabs";
import type { getElectronBrowser } from "./utils";

type Bridge = Pick<NonNullable<ReturnType<typeof getElectronBrowser>>, "getState" | "onStateChange">;
type Listener = (tabs: BrowserPanelTab[], activeId: string | null, phonePasskeyShown: boolean) => void;

const connections = new WeakMap<Bridge, ReturnType<typeof connect>>();

function connect(browser: Bridge) {
  const sessions = new Map<string, Set<Listener>>();
  let latest: BrowserStatePayload | undefined;

  function deliver(id: string, listeners: Iterable<Listener>, state: BrowserStatePayload, shown: boolean) {
    const tabs = browserTabsForSession(state.tabs ?? [], id);
    const active = activeBrowserTabIdForSession(state, id, tabs);
    for (const listener of listeners) listener(tabs, active, shown);
  }

  function publish(state: BrowserStatePayload) {
    latest = state;
    for (const [id, listeners] of sessions) deliver(id, listeners, state, Boolean(state.phonePasskeyShown));
  }

  const off = browser.onStateChange?.(publish);
  void browser.getState?.().then((state) => {
    if (state && !latest) publish(state);
  }).catch(() => undefined);

  return (id: string, listener: Listener) => {
    const listeners = sessions.get(id) ?? new Set<Listener>();
    sessions.set(id, listeners);
    listeners.add(listener);
    if (latest) deliver(id, [listener], latest, false);
    return () => {
      if (!listeners.delete(listener)) return;
      if (!listeners.size) sessions.delete(id);
      if (sessions.size) return;
      connections.delete(browser);
      off?.();
    };
  };
}

export function subscribeBrowserSession(browser: Bridge, id: string, listener: Listener) {
  const subscribe = connections.get(browser) ?? connect(browser);
  connections.set(browser, subscribe);
  return subscribe(id, listener);
}
