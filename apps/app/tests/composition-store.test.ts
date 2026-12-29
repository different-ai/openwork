import { expect, test } from "bun:test";
import { compositionStore, recordingStore } from "../src/react-app/kernel/modules/composition-store";

const office = { id: "office", name: "Office", version: "1", sources: [] };
const field = { ...office, id: "field", name: "Field Sales" };
const release = { digest: "current", organizationId: "org", apps: [office, field] };

// Bun has no Web Locks. Defer each grant so a tab can become stale before its callback runs.
function tabs() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  };
  const held = new Map<Lock, Promise<void>>();
  const locks = {
    async request(name: string, options: LockOptions, run: LockGrantedCallback<unknown>) {
      const lock: Lock = { name, mode: options.mode ?? "exclusive" };
      const conflicts = [...held].filter(([other]) => other.name === name && (other.mode === "exclusive" || lock.mode === "exclusive"));
      if (conflicts.length && options.ifAvailable) return run(null);
      if (conflicts.length) await Promise.all(conflicts.map(([, done]) => done));
      const { promise, resolve } = Promise.withResolvers<void>();
      held.set(lock, promise);
      await Promise.resolve();
      try { return await run(lock); }
      finally { held.delete(lock); resolve(); }
    },
  } as Pick<LockManager, "request">;
  const open = (workspace = "ws", scope = "person") => compositionStore(release, scope, workspace, storage, locks);
  return { open, storage, locks, data, held };
}

test("only one tab can commit a shared snapshot, and the loser must review the winning revision", async () => {
  const { open, held } = tabs();
  const a = open(), b = open();
  const raw = b.read();
  const results = await Promise.allSettled([
    a.save(a.read(), { app: field }),
    b.save(raw, { provider: "voice" }),
  ]);
  expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(held.size).toBe(0);
  expect(b.decode(b.read())).toMatchObject({ app: field, provider: null });
  await expect(b.save(raw, { provider: "voice" })).rejects.toThrow("changed");
  await b.save(b.read(), { provider: "voice" });
  expect(a.decode(a.read())).toMatchObject({ app: field, provider: "voice" });
});

test("a stale snapshot or a dismissed review defeats a delayed save inside the lock", async () => {
  const { open, data } = tabs();
  const a = open();
  await a.save("", { provider: "voice" });
  const raw = a.read();
  const pending = a.save(raw, { app: field });
  data.clear();
  await expect(pending).rejects.toThrow("changed");
  let current = true;
  const dismissed = a.save("", { app: field }, () => { if (!current) throw new Error("Dismissed"); });
  current = false;
  await expect(dismissed).rejects.toThrow("Dismissed");
  expect(a.read()).toBe("");
});

test("all active recording owners block remote switches and provider writes only in scope", async () => {
  const { open, held } = tabs();
  const a = recordingStore(open()), b = recordingStore(open()), other = open();
  const unsubscribe = b.subscribe(() => {});
  a.report("composer", true);
  a.report("page", true);
  b.report("composer", true);
  expect(held.size).toBe(2);
  await expect(other.save("", { app: field })).rejects.toThrow("recording");
  await open("ws2").save("", { app: field });
  await open("ws", "other").save("", { app: field });
  a.report("composer", false);
  await expect(other.save("", { provider: "voice" })).rejects.toThrow("recording");
  a.report("page", false);
  await expect(other.save("", { app: field })).rejects.toThrow("recording");
  unsubscribe();
  await Promise.resolve();
  expect(held.size).toBe(0);
  expect(other.read()).toBe("");
  await other.save("", { app: field });
  expect(other.decode(other.read()).app).toBe(field);
});

test("a local recording starting before a pending switch commits cancels that switch", async () => {
  const { open } = tabs();
  const store = open();
  const voice = recordingStore(store);
  const switching = store.save("", { app: field });
  voice.report("composer", true);
  await expect(switching).rejects.toThrow("recording");
  voice.report("composer", false);
  expect(store.read()).toBe("");
});

test("a remote switch that won the lock first is deferred in the recording tab until stop", async () => {
  const { open } = tabs();
  const tab = open(), other = open();
  const voice = recordingStore(tab);
  const switching = other.save("", { app: field });
  voice.report("composer", true);
  await switching;
  expect(other.decode(other.read()).app).toBe(field);
  expect(tab.decode(tab.read()).app).toBe(office);
  voice.report("composer", false);
  expect(tab.decode(tab.read()).app).toBe(field);
});

test("without Web Locks the tab keeps an isolated snapshot and never publishes unlocked changes", async () => {
  const { open, storage } = tabs();
  const shared = open();
  await shared.save("", { provider: "voice" });
  const tab = compositionStore(release, "person", "ws", storage, null);
  const snapshot = tab.read();
  expect(tab.temporary()).toBeTrue();
  expect(tab.decode(snapshot).provider).toBe("voice");
  await shared.save(snapshot, { provider: null });
  expect(tab.read()).toBe(snapshot);
  tab.save(snapshot, { app: field });
  expect(() => tab.save(snapshot, { app: office })).toThrow("changed");
  expect(tab.decode(tab.read())).toMatchObject({ app: field, provider: "voice" });
  expect(shared.decode(shared.read())).toMatchObject({ app: office, provider: null });
});

test("a failed storage read never authorizes overwriting a shared revision", async () => {
  const { open, storage, data } = tabs();
  const a = open();
  await a.save("", { app: field });
  const raw = a.read();
  storage.getItem = () => { throw new Error("Storage denied"); };
  await expect(a.save(a.read(), { provider: "voice" })).rejects.toThrow("Storage denied");
  expect([...data.values()]).toEqual([raw]);
});

test("unsaved editors and recordings hold independent protection until the last release", async () => {
  const { open } = tabs();
  const a = open(), b = open();
  const first = a.holdEditing(), second = a.holdEditing();
  const stop = a.holdRecording();
  expect(a.editing()).toBe(true);
  await expect(b.save("", { app: field })).rejects.toThrow("file edits");
  first();
  first();
  expect(a.editing()).toBe(true);
  second();
  expect(a.editing()).toBe(false);
  await expect(b.save("", { app: field })).rejects.toThrow("recording");
  stop();
  await Promise.resolve();
  await b.save("", { app: field });
  expect(a.decode(a.read()).app.id).toBe("field");
});
