import { useExtensionHolds } from "./extension-holds";
import { useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExtensionPin } from "@openwork/types/extensions";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";
import type { ClientSource, Release } from "@openwork/ui/modules";
import { freshGrant } from "./activation";
import { matching, type ExtensionConnection, type Installations } from "./installed-extensions";

const ttl = 25_000;
const organizationApp = { id: "organization", name: "OpenWork", version: "1.0.0" };
const idle = (data?: Installations) => data && !data.pins.length && !data.models.length;
function metadata(pin: ExtensionPin): ClientSource {
  return { id: pin.id, name: pin.name, version: pin.version, digest: pin.digest, entry: "client.mjs", files: ["client.mjs"], features: {}, permissions: [] };
}
const empty: { clients: ClientSource[]; choices: Approval[] } = { clients: [], choices: [] };
const subscribe = () => () => {};
const read = () => empty;
type Approval = PersistentModel & { current(): boolean };
type Entry = {
  pin: ExtensionPin;
  dispose(): void;
  load(): Promise<boolean>;
  binding?: ReturnType<ExtensionConnection["bind"]>;
  source?: ClientSource;
  choices?: Approval[];
  hold(): ReturnType<ExtensionConnection["holds"]["acquire"]>;
  recordings: Map<string, () => void>;
  retries: number;
  nextPoll: number;
};

function visit(connection: ExtensionConnection, retired: Set<string>, visible: () => Installations | undefined, refresh: () => void,
  watch: (sync: () => void) => () => void) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let snapshot = empty;
  let poll = 0;
  const preferences: Release = {
    organizationId: connection.organizationId,
    get digest() { return visible()?.digest ?? ""; },
    apps: [{ ...organizationApp, sources: visible()?.pins.map(metadata) ?? [] }],
  };

  function publish(client: boolean) {
    const values = [...entries.values()];
    snapshot = client
      ? { ...snapshot, clients: values.flatMap(entry => entry.source ?? []) }
      : { ...snapshot, choices: values.flatMap(entry => entry.choices ?? []) };
    for (const notify of listeners) notify();
  }

  function create(pin: ExtensionPin): Entry {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted &&
      (pin.client ? visible()?.pins : visible()?.models)?.some(item => matching(item, pin)) === true;
    const binding = pin.client ? connection.bind(pin, current, () => {
      entry.dispose();
      entry.source = undefined;
      publish(true);
      refresh();
    }) : undefined;
    const entry: Entry = {
      pin, binding, retries: 0, nextPoll: 0, recordings: new Map(),
      hold() {
        if (!binding?.current() || !entry.source || entry.source.failed) throw new Error("This extension is unavailable.");
        return connection.holds.acquire(controller.signal);
      },
      dispose() {
        controller.abort();
        binding?.dispose();
        for (const release of entry.recordings.values()) release();
        entry.recordings.clear();
      },
      async load() {
        if (binding) {
          const source = metadata(pin);
          const ui = await binding.activate().catch(() => { binding.dispose(); return null; });
          if (!current()) return false;
          entry.source = ui ? { ...source, permissions: [...pin.actions], ...ui }
            : { ...source, failed: true };
          publish(true);
          return ui === undefined;
        }
        const choices = await connection.behavior(pin, controller.signal).catch(() => []);
        if (!current()) return false;
        entry.choices = choices?.map(choice => ({ ...choice, current }));
        publish(false);
        return choices === undefined;
      },
    };
    return entry;
  }

  function sync() {
    const data = visible();
    if (!data) return;
    poll++;
    const targets = [...data.pins, ...data.models];
    for (const [id, entry] of entries) {
      if (targets.some(pin => matching(entry.pin, pin))) continue;
      entries.delete(id);
      entry.dispose();
      publish(entry.pin.client);
    }
    for (const pin of targets) {
      if (pin.client && retired.has(pin.id)) continue;
      const entry = entries.get(pin.id) ?? create(pin);
      entries.set(pin.id, entry);
      if (entry.nextPoll > poll) continue;
      entry.nextPoll = Infinity;
      void entry.load().then(retry => {
        if (retry) entry.nextPoll = poll + Math.min(8, 2 ** entry.retries++);
      });
    }
  }

  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      const stop = watch(sync);
      sync();
      return () => {
        stop();
        listeners.delete(fn);
        if (listeners.size) return;
        for (const entry of entries.values()) {
          if (entry.binding?.started()) retired.add(entry.pin.id);
          entry.dispose();
        }
        entries.clear();
        snapshot = empty;
      };
    },
    read: () => snapshot,
    preferences,
    hold(source: string) {
      const entry = entries.get(source);
      if (!entry) throw new Error("This extension is unavailable.");
      return entry.hold();
    },
    report(source: string, id: string, live: boolean, report: (key: string, value: boolean) => void) {
      const entry = entries.get(source);
      if (!entry?.binding?.current() || !entry.source || entry.source.failed) return;
      const key = source + "/" + id;
      if (!live) {
        entry.recordings.get(key)?.();
        entry.recordings.delete(key);
      } else if (!entry.recordings.has(key)) {
        const hold = entry.hold();
        entry.recordings.set(key, () => { hold.release(); report(key, false); });
        report(key, true);
      }
    },
    current: () => !!visible() && snapshot.clients.some(source => !source.failed && entries.get(source.id)?.binding?.current()),
    active: (source: string) => entries.get(source)?.binding?.current() === true,
    sessions(source: string, open: (sessionId: string, title: string) => void) {
      const entry = entries.get(source);
      if (entry?.source && !entry.source.failed) return entry.binding?.sessions?.(open);
    },
    access(source: string) {
      const entry = entries.get(source);
      const binding = entry?.binding;
      return {
        async discover(signal?: AbortSignal) {
          signal?.throwIfAborted();
          if (entry?.source?.failed) return [];
          if (!binding?.current() || !entry?.source) throw new Error("This extension is unavailable.");
          return [...entry.source.permissions];
        },
        async call(action: string, input?: unknown, signal?: AbortSignal, request?: string) {
          if (!binding || !entry?.source || entry.source.failed) throw new Error("This extension is unavailable.");
          return binding.call(action, input, { signal, request });
        },
      };
    },
  };
}

export function useInstalledExtensions(connection: ExtensionConnection | undefined, session: string | null, granted: () => boolean) {
  const cache = useQueryClient();
  const queryKey = useMemo(() => ["den", "installed-extensions", session], [session]);
  const retired = useMemo(() => new Set<string>(), [queryKey]);
  const held = useExtensionHolds(connection?.holds);
  const catalog = useQuery<Installations>({
    refetchIntervalInBackground: held,
    queryKey, enabled: !!connection && !!session, retry: false, gcTime: 0,
    staleTime: ({ state }) => idle(state.data) ? 90_000 : ttl,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) => idle(state.data) ? 60_000 : 10_000,
    queryFn: async ({ signal }) => {
      if (!connection || !session) throw new Error("Select a signed-in workspace first.");
      return connection.discover(granted, signal);
    },
  });
  const current = connection && session && catalog.isSuccess && !catalog.isStale && !catalog.isPaused ? catalog.data : null;
  const fresh = !!current;
  const active = useMemo(() => {
    if (!connection || !fresh) return null;
    return visit(connection, retired, () => {
      const state = cache.getQueryState<Installations>(queryKey);
      return granted() && freshGrant(state, ttl) ? state?.data : undefined;
    }, () => { void cache.refetchQueries({ queryKey, exact: true }); }, sync => {
      const queries = cache.getQueryCache();
      const catalog = queries.find({ queryKey, exact: true });
      return queries.subscribe(event => {
        if (event.type === "updated" && event.query === catalog && event.action.type === "success") sync();
      });
    });
  }, [cache, granted, queryKey, connection, fresh, retired]);
  const { clients, choices } = useSyncExternalStore(active?.subscribe ?? subscribe, active?.read ?? read, read);

  const digest = current?.digest;
  const ui = useMemo(() => {
    if (!connection || !active || !digest || !clients.some(source => !source.failed)) return null;
    const release: Release = { organizationId: connection.organizationId, digest, apps: [
      { ...organizationApp, sources: clients },
    ] };
    const services = Object.fromEntries(clients.map(source => [source.id, [...source.permissions]]));
    return { release, services, visit: active,
      call: (source: string, action: string, input: unknown, signal: AbortSignal, request: string) =>
        active.access(source).call(action, input, signal, request),
    };
  }, [active, connection, digest, clients]);
  const models = useMemo(() => {
    const persistent = choices.filter(item => !item.behaviorId);
    return { persistent: persistent.length === 1 ? persistent[0] : undefined, behaviors: choices.filter(item => item.behaviorId) };
  }, [choices]);
  const staged = current?.staged || current?.pins.some(pin => retired.has(pin.id));
  return { ui, ...models, failed: !ui && clients.length > 0, staged };
}
