import { useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ClientApp, Release } from "@openwork/ui/modules";
import { confirmedGrant } from "./activation";
import { extensionChoices, type ExtensionChoice } from "./extension-choices";
import { useExtensionHolds } from "./extension-holds";
import { extensionRuntime } from "./extension-runtime";
import { ExtensionAccessEnded, type ExtensionConnection, type Installations } from "./installed-extensions";

const ttl = 25_000;
const organizationApp = { id: "organization", name: "OpenWork", version: "1.0.0" };
const ended: Installations = { pins: [], models: [] };
const idle = (data?: Installations) => data && !data.pins.length && !data.models.length;
type Snapshot = ReturnType<ReturnType<typeof extensionRuntime>["read"]> & { choices: ExtensionChoice[] };
const empty: Snapshot = { clients: [], waiting: [], failed: [], choices: [] };
const subscribe = () => () => {};
const read = () => empty;

function installedRuntime(cache: QueryClient, queryKey: readonly unknown[], connection: ExtensionConnection, granted: () => boolean, locked: () => boolean) {
  const listeners = new Set<() => void>();
  let snapshot = empty;
  const confirmed = () => granted() && confirmedGrant(cache.getQueryState<Installations>(queryKey), ttl);
  const refresh = () => { void cache.refetchQueries({ queryKey, exact: true }); };
  const publish = () => {
    snapshot = { ...runtime.read(), choices: choices.read() };
    for (const notify of listeners) notify();
  };
  const runtime = extensionRuntime(connection, { confirmed, refresh }, locked, publish);
  const choices = extensionChoices(connection, confirmed, publish);
  const app: ClientApp = { ...organizationApp, get sources() { return runtime.sources(); } };
  const preferences: Release = { organizationId: connection.organizationId, digest: "", apps: [app] };

  function sync() {
    const data = confirmed() && cache.getQueryData<Installations>(queryKey);
    if (!data) return;
    runtime.sync(data);
    choices.sync(data);
  }

  return {
    ...runtime, preferences,
    read: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      const queries = cache.getQueryCache();
      const stop = queries.subscribe(event => {
        if (event.type === "updated" && event.action.type === "success" && event.query === queries.find({ queryKey, exact: true })) sync();
      });
      sync();
      return () => {
        stop();
        listeners.delete(notify);
        if (listeners.size) return;
        runtime.dispose();
        choices.dispose();
        snapshot = empty;
      };
    },
  };
}

export function useInstalledExtensions(connection: ExtensionConnection | undefined, enabled: boolean, granted: () => boolean, locked: () => boolean) {
  const cache = useQueryClient();
  const queryKey = useMemo(() => ["den", "installed-extensions", connection ? crypto.randomUUID() : null], [connection]);
  const held = useExtensionHolds(connection?.holds);
  const catalog = useQuery<Installations>({
    refetchIntervalInBackground: held,
    queryKey, enabled: !!connection && enabled, retry: false, gcTime: 0,
    staleTime: ({ state }) => idle(state.data) ? 90_000 : ttl,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) => idle(state.data) ? 60_000 : 10_000,
    queryFn: ({ signal }) => {
      if (!connection) throw new Error("Select a signed-in workspace first.");
      return connection.discover(granted, signal).catch(error => {
        if (error instanceof ExtensionAccessEnded) return ended;
        throw error;
      });
    },
  });
  const runtime = useMemo(() => connection ? installedRuntime(cache, queryKey, connection, granted, locked) : null, [cache, queryKey, connection, granted, locked]);
  const { clients, waiting, failed, choices } = useSyncExternalStore(runtime?.subscribe ?? subscribe, runtime?.read ?? read, read);

  const ui = useMemo(() => {
    if (!connection || !runtime || !clients.some(source => !source.failed)) return null;
    const digest = clients.map(source => source.id + "@" + source.digest).join(",");
    const release: Release = { organizationId: connection.organizationId, digest, apps: [{ ...organizationApp, sources: clients }] };
    const services = Object.fromEntries(clients.map(source => [source.id, [...source.permissions]]));
    return { release, services, visit: runtime,
      call: (source: string, action: string, input: unknown, signal: AbortSignal, request: string) =>
        runtime.access(source).call(action, input, signal, request),
    };
  }, [runtime, connection, clients]);
  const fresh = catalog.isSuccess && !catalog.isStale && !catalog.isPaused;
  const models = useMemo(() => {
    const offered = fresh ? choices : [];
    const persistent = offered.filter(item => !item.behaviorId);
    return { persistent: persistent.length === 1 ? persistent[0] : undefined, behaviors: offered.filter(item => item.behaviorId) };
  }, [fresh, choices]);
  return { ui, ...models, waiting, failed: !ui && clients.length > 0, updateFailed: failed.length > 0 };
}
