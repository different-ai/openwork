import { useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExtensionPin } from "@openwork/types/extensions";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";
import type { ClientSource, Release } from "@openwork/ui/modules";
import { freshGrant } from "./activation";
import { matching, type ExtensionConnection, type Installations } from "./installed-extensions";

const ttl = 25_000;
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
  retries: number;
  wait: number;
};

function visit(connection: ExtensionConnection, visible: () => Installations | undefined, refresh: () => void,
  watch: (sync: () => void) => () => void) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let snapshot = empty;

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
      controller.abort();
      entry.source = undefined;
      publish(true);
      refresh();
    }) : undefined;
    const entry: Entry = {
      pin, binding, retries: 0, wait: 0,
      dispose() { controller.abort(); binding?.dispose(); },
      async load() {
        if (binding) {
          const source = { id: pin.id, name: pin.name, version: pin.version, digest: pin.digest, entry: "client.mjs", files: ["client.mjs"] };
          const ui = await binding.activate().catch(() => { binding.dispose(); return null; });
          if (!current()) return false;
          entry.source = ui ? { ...source, permissions: [...pin.actions], ...ui }
            : { ...source, permissions: [], features: {}, failed: true };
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
    const targets = [...data.pins, ...data.models];
    for (const [id, entry] of entries) {
      if (targets.some(pin => matching(entry.pin, pin))) continue;
      entries.delete(id);
      entry.dispose();
      publish(entry.pin.client);
    }
    for (const pin of targets) {
      const entry = entries.get(pin.id) ?? create(pin);
      entries.set(pin.id, entry);
      if (entry.wait-- > 0) continue;
      entry.wait = Infinity;
      void entry.load().then(retry => {
        if (retry) entry.wait = Math.min(8, 2 ** entry.retries++) - 1;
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
        for (const entry of entries.values()) entry.dispose();
        entries.clear();
        snapshot = empty;
      };
    },
    read: () => snapshot,
    current: () => !!visible() && snapshot.clients.some(source => !source.failed && entries.get(source.id)?.binding?.current()),
    active: (source: string) => entries.get(source)?.binding?.current() === true,
    async call(source: string, action: string, input: unknown, signal: AbortSignal, request: string) {
      const entry = entries.get(source);
      if (!entry?.binding || !entry.source || entry.source.failed) throw new Error("This extension is unavailable.");
      return entry.binding.call(action, input, { signal, request });
    },
  };
}

export function useInstalledExtensions(connection: ExtensionConnection | undefined, session: string | null, granted: () => boolean) {
  const cache = useQueryClient();
  const queryKey = useMemo(() => ["den", "installed-extensions", session], [session]);
  const catalog = useQuery<Installations>({
    queryKey, enabled: !!connection && !!session, retry: false, gcTime: 0, staleTime: ({ state: { data } }) => data && !data.pins.length && !data.models.length ? 90_000 : ttl,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state: { data } }) => data && !data.pins.length && !data.models.length ? 60_000 : 10_000,
    queryFn: async ({ signal }) => {
      if (!connection || !session) throw new Error("Select a signed-in workspace first.");
      return connection.discover(granted, signal);
    },
  });
  const current = connection && session && catalog.isSuccess && !catalog.isStale && !catalog.isPaused ? catalog.data : null;
  const fresh = !!current;
  const active = useMemo(() => {
    if (!connection || !fresh) return null;
    return visit(connection, () => {
      const state = cache.getQueryState<Installations>(queryKey);
      return granted() && freshGrant(state, ttl) ? state?.data : undefined;
    }, () => { void cache.refetchQueries({ queryKey, exact: true }); }, sync => {
      const queries = cache.getQueryCache();
      const catalog = queries.find({ queryKey, exact: true });
      return queries.subscribe(event => {
        if (event.type === "updated" && event.query === catalog && event.action.type === "success") sync();
      });
    });
  }, [cache, granted, queryKey, connection, fresh]);
  const { clients, choices } = useSyncExternalStore(active?.subscribe ?? subscribe, active?.read ?? read, read);

  const digest = current?.digest;
  const ui = useMemo(() => {
    if (!connection || !active || !digest || !clients.some(source => !source.failed)) return null;
    const release: Release = { organizationId: connection.organizationId, digest, apps: [
      { id: "organization", name: "OpenWork", version: "1.0.0", sources: clients },
    ] };
    const services = Object.fromEntries(clients.map(source => [source.id, [...source.permissions]]));
    return { release, services, visit: active, current: active.current, call: active.call };
  }, [active, connection, digest, clients]);
  const models = useMemo(() => {
    const persistent = choices.filter(item => !item.behaviorId);
    return { persistent: persistent.length === 1 ? persistent[0] : undefined, behaviors: choices.filter(item => item.behaviorId) };
  }, [choices]);
  return { ui, ...models, failed: !ui && clients.length > 0, staged: current?.staged };
}
