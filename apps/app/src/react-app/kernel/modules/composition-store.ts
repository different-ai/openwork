import { z } from "zod";
import { defaultsFor, type ClientApp, type Decisions, type Release } from "@openwork/ui/modules";

const preferences = z.strictObject({
  selected: z.string(),
  revision: z.string(),
  provider: z.strictObject({ source: z.string(), release: z.string() }).nullable(),
  apps: z.record(z.string(), z.strictObject({
    version: z.string(), disabled: z.array(z.string()), choose: z.record(z.string(), z.string()),
  })),
});
type Preferences = z.infer<typeof preferences>;
function appVersion(app: ClientApp) {
  return JSON.stringify([app.version, defaultsFor(app), app.sources.map(source => [source.id, source.digest])]);
}

export function compositionStore(release: Release, scope: string, workspace: string, storage: Storage) {
  const key = "openwork.ui.v1:" + JSON.stringify([release.organizationId, scope, workspace]);
  const listeners = new Set<() => void>();
  let memory: string | undefined;
  const read = () => {
    if (memory !== undefined) return memory;
    try { return storage.getItem(key) ?? ""; } catch { return ""; }
  };
  function decode(raw: string) {
    let prefs: Preferences;
    try { prefs = preferences.parse(JSON.parse(raw)); }
    catch { prefs = { selected: "", revision: "default", provider: null, apps: {} }; }
    const app = release.apps.find(item => item.id === prefs.selected) ?? release.apps[0];
    const prior = prefs.apps[app.id];
    const edits = prior?.version === appVersion(app) ? { disabled: prior.disabled, choose: prior.choose } : defaultsFor(app);
    const provider = prefs.provider?.release === release.digest ? prefs.provider.source : null;
    return { app, edits, provider, revision: prefs.revision, prefs };
  }
  function notify() { for (const fn of listeners) fn(); }
  function save(raw: string, edit: { app?: ClientApp; edits?: Decisions; provider?: string | null }) {
    if (read() !== raw) throw new Error("The app changed. Review the current version first.");
    const { app, prefs } = decode(raw);
    if (edit.app) {
      if (!release.apps.includes(edit.app)) throw new Error("This app is no longer installed.");
      prefs.selected = edit.app.id;
    }
    if (edit.edits) prefs.apps[app.id] = { ...edit.edits, version: appVersion(app) };
    if (edit.provider !== undefined) prefs.provider = edit.provider ? { source: edit.provider, release: release.digest } : null;
    prefs.revision = crypto.randomUUID();
    const value = JSON.stringify(prefs);
    try { storage.setItem(key, value); memory = undefined; } catch { memory = value; }
    notify();
  }
  function subscribe(fn: () => void) {
    const update = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;
      memory = undefined;
      fn();
    };
    listeners.add(fn);
    window.addEventListener("storage", update);
    return () => { listeners.delete(fn); window.removeEventListener("storage", update); };
  }
  return { read, decode, subscribe, save };
}

export function recordingStore() {
  let controller = new AbortController();
  const live = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    read: () => live.size > 0,
    signal: () => controller.signal,
    subscribe(fn: () => void) {
      if (controller.signal.aborted) controller = new AbortController();
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (!listeners.size) controller.abort();
      };
    },
    report(id: string, active: boolean) {
      const before = live.size;
      if (active) live.add(id);
      else live.delete(id);
      if (!before !== !live.size) for (const fn of listeners) fn();
    },
  };
}
