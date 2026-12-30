import { reportRecordingActivity } from "./recording-activity";
import type { ClientApp, Decisions, Release } from "@openwork/ui/modules";
import { appPreferences, readPreferences } from "./composition-preferences";

function browserStorage() {
  try { return window.localStorage; } catch { return null; }
}

function browserLocks(): Pick<LockManager, "request"> | null | undefined {
  if (typeof window === "undefined") return undefined;
  try { return window.navigator.locks ?? null; } catch { return null; }
}

type PreferenceEdit = { app?: ClientApp; edits?: Decisions; reset?: boolean; provider?: string | null };
const busy = "Save or discard file edits, stop recording or finish changing the app in the other window first.";

export function compositionStore(release: Release, scope: string, workspace: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null = browserStorage(), locks = browserLocks()) {
  const key = "openwork.ui.v1:" + JSON.stringify([release.organizationId, scope, workspace]);
  const listeners = new Set<() => void>();
  const captures = new Set<AbortController>();
  const editors = new Set<AbortController>();
  let memory: string | undefined;
  let recordingSnapshot: string | undefined;
  const read = () => {
    if (recordingSnapshot !== undefined) return recordingSnapshot;
    if (memory !== undefined) return memory;
    try { return storage?.getItem(key) ?? ""; } catch { return ""; }
  };
  if (!storage || locks === null) memory = read();
  function decode(raw: string) {
    const prefs = readPreferences(raw, key);
    const app = release.apps.find(item => item.id === prefs.selected) ?? release.apps[0];
    const { edits } = appPreferences(app, prefs.apps[app.id], scope === "local");
    const provider = prefs.provider?.release === release.digest ? prefs.provider.source : null;
    return { app, edits, provider, revision: prefs.revision, prefs };
  }
  function notify() { for (const fn of listeners) fn(); }
  function commit(raw: string, edit: PreferenceEdit, ready?: () => void) {
    if (captures.size) throw new Error(busy);
    if ((memory ?? storage?.getItem(key) ?? "") !== raw) throw new Error("The app changed. Review the current version first.");
    ready?.();
    const { app, prefs } = decode(raw);
    if (edit.app) {
      if (!release.apps.includes(edit.app)) throw new Error("This app is no longer installed.");
      prefs.selected = edit.app.id;
    }
    if (edit.edits) {
      const prior = edit.reset ? undefined : prefs.apps[app.id];
      prefs.apps[app.id] = appPreferences(app, prior, scope === "local").save(edit.edits);
    }
    if (edit.provider !== undefined) prefs.provider = edit.provider ? { source: edit.provider, release: release.digest } : null;
    prefs.revision = crypto.randomUUID();
    const value = JSON.stringify(prefs);
    if (memory !== undefined || !storage) memory = value;
    else try { storage.setItem(key, value); } catch { memory = value; }
    notify();
  }
  function save(raw: string, edit: PreferenceEdit, ready?: () => void) {
    if (!locks || memory !== undefined) return commit(raw, edit, ready);
    return locks.request(key, { mode: "exclusive", ifAvailable: true }, async lock => {
      if (!lock) throw new Error(busy);
      commit(raw, edit, ready);
    });
  }
  function holdActivity(editing: boolean) {
    const capture = new AbortController();
    recordingSnapshot ??= read();
    captures.add(capture);
    if (editing) editors.add(capture);
    if (locks && memory === undefined) {
      const stopped = new Promise<void>(resolve => { capture.signal.onabort = () => resolve(); });
      void locks.request(key, { mode: "shared" }, () => stopped).catch(() => {
        if (captures.has(capture)) memory = read();
      });
    }
    return () => {
      capture.abort();
      if (!captures.delete(capture)) return;
      editors.delete(capture);
      if (captures.size) return;
      const prior = recordingSnapshot;
      recordingSnapshot = undefined;
      if (prior !== read()) notify();
    };
  }
  function subscribe(fn: () => void) {
    const update = (event: StorageEvent) => {
      if (memory !== undefined || captures.size) return;
      if (event.key !== null && event.key !== key) return;
      fn();
    };
    listeners.add(fn);
    window.addEventListener("storage", update);
    return () => { listeners.delete(fn); window.removeEventListener("storage", update); };
  }
  return { read, decode, subscribe, save, holdRecording: () => holdActivity(false), holdEditing: () => holdActivity(true),
    editing: () => editors.size > 0, temporary: () => memory !== undefined };
}

export function recordingStore(store?: Pick<ReturnType<typeof compositionStore>, "holdRecording"> | null) {
  let controller = new AbortController();
  let release: (() => void) | undefined;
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
        if (!listeners.size) {
          controller.abort();
          live.clear();
          reportRecordingActivity(live, false);
          release?.();
          release = undefined;
        }
      };
    },
    report(id: string, active: boolean) {
      if (controller.signal.aborted) return;
      const wasRecording = live.size > 0;
      if (active) live.add(id);
      else live.delete(id);
      if (wasRecording === (live.size > 0)) return;
      reportRecordingActivity(live, live.size > 0);
      if (live.size) release = store?.holdRecording();
      else { release?.(); release = undefined; }
      for (const fn of listeners) fn();
    },
  };
}
