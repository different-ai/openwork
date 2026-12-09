import { afterAll, describe, expect, test } from "bun:test";

const saved = new Map<string, string>();
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => { saved.set(name, value); },
    removeItem: (name: string) => { saved.delete(name); },
  },
});
const { migrateSessionManagementState, useSessionManagementStore } = await import(
  "../src/react-app/domains/session/sidebar/session-management-store"
);

afterAll(() => {
  if (originalLocalStorage) Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

const key = "openwork.react.sessionManagement";
const persisted = { pinnedIds: ["ses_pinned"], sidebarView: "feed", workedAtById: { ses_stale: 1_796_000_000_000 } };

describe("saved session activity stamps", () => {
  test("are dropped once when state saved before version 1 is restored", async () => {
    saved.set(key, JSON.stringify({ state: persisted, version: 0 }));
    await useSessionManagementStore.persist.rehydrate();
    const state = useSessionManagementStore.getState();
    expect(state.workedAtById).toEqual({});
    expect(state.pinnedIds).toEqual(["ses_pinned"]);
    expect(state.sidebarView).toBe("feed");
    expect(JSON.parse(saved.get(key) ?? "{}")).toMatchObject({ version: 1, state: { workedAtById: {} } });
  });

  test("survive restarts after the cleanup", async () => {
    saved.set(key, JSON.stringify({ state: persisted, version: 1 }));
    await useSessionManagementStore.persist.rehydrate();
    expect(useSessionManagementStore.getState().workedAtById).toEqual(persisted.workedAtById);
    expect(migrateSessionManagementState(persisted, 1)).toBe(persisted);
  });
});
