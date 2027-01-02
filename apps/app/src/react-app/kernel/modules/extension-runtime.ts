import type { ExtensionPin } from "@openwork/types/extensions";
import type { ClientSource, ExtensionHold } from "@openwork/ui/modules";
import { matching, type ExtensionConnection, type Installations } from "./installed-extensions";

type Access = { confirmed: () => boolean; refresh: () => void };
type Version = {
  pin: ExtensionPin;
  binding: ReturnType<ExtensionConnection["bind"]>;
  source: ClientSource;
  stage: "downloading" | "downloaded" | "starting" | "started";
  holds: Set<ExtensionHold>;
  recordings: Map<string, ExtensionHold>;
};
type Recorder = { signal: () => AbortSignal; report: (id: string, recording: boolean) => void };
type Slot = { live?: Version; next?: Version; waiting: boolean; forced: boolean; failed: boolean; retries: number; nextPoll: number };
type Snapshot = { clients: ClientSource[]; waiting: string[]; failed: string[] };

const none: Snapshot = { clients: [], waiting: [], failed: [] };
const unavailable = () => new Error("This extension is unavailable.");
const release = (pin: ExtensionPin) => JSON.stringify([pin.id, pin.revision, pin.digest, pin.actions]);
const running = (slot?: Slot) => slot?.live?.source.failed ? undefined : slot?.live;

export function extensionMetadata(pin: ExtensionPin): ClientSource {
  return { id: pin.id, name: pin.name, version: pin.version, digest: pin.digest, entry: "client.mjs", files: ["client.mjs"], features: {}, permissions: [] };
}

function keep<T>(before: T[], after: T[]) {
  return before.length === after.length && before.every((item, i) => item === after[i]) ? before : after;
}

export function extensionRuntime(connection: ExtensionConnection, access: Access, locked: () => boolean, notify: () => void) {
  const slots = new Map<string, Slot>();
  const spent = new Set<string>();
  const pages = new Map<symbol, { source: string; notify: () => void }>();
  let approved: ExtensionPin[] = [];
  let snapshot = none;
  let poll = 0;

  function publish() {
    const rows = [...slots].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const next = {
      clients: keep(snapshot.clients, rows.flatMap(([, slot]) => slot.live?.source ?? [])),
      waiting: keep(snapshot.waiting, rows.flatMap(([id, slot]) => slot.waiting ? [id] : [])),
      failed: keep(snapshot.failed, rows.flatMap(([id, slot]) => slot.failed ? [id] : [])),
    };
    if (next.clients === snapshot.clients && next.waiting === snapshot.waiting && next.failed === snapshot.failed) return;
    snapshot = next;
    notify();
    for (const page of pages.values()) page.notify();
  }

  function remove(id: string) {
    const slot = slots.get(id);
    slots.delete(id);
    slot?.live?.binding.dispose();
    slot?.next?.binding.dispose();
  }

  function create(pin: ExtensionPin): Version {
    const version: Version = {
      pin, source: extensionMetadata(pin), stage: "downloading", holds: new Set(), recordings: new Map(),
      binding: connection.bind(pin, access.confirmed, () => {
        spent.add(release(pin));
        if (slots.get(pin.id)?.live === version) {
          remove(pin.id);
          publish();
        }
        access.refresh();
      }, { refresh: access.refresh, settled: settle }),
    };
    return version;
  }

  function held(id: string, slot: Slot) {
    if (slot.forced) return false;
    const live = running(slot);
    return locked() || (!!live && (live.holds.size > 0 || live.recordings.size > 0 || live.binding.busy() || [...pages.values()].some(page => page.source === id)));
  }

  function acquire(live: Version, owner: AbortSignal, ended: (hold: ExtensionHold) => void) {
    const hold = connection.holds.acquire(owner);
    hold.signal.addEventListener("abort", () => {
      ended(hold);
      settle();
    }, { once: true });
    return hold;
  }

  function fail(slot: Slot, next: Version) {
    spent.add(release(next.pin));
    next.binding.dispose();
    Object.assign(slot, { next: undefined, waiting: false, forced: false });
    if (running(slot)) slot.failed = true;
    else slot.live = { ...next, source: { ...next.source, failed: true } };
    publish();
  }

  async function download(slot: Slot, next: Version) {
    if (slot.nextPoll > poll) return;
    slot.nextPoll = Infinity;
    const ready = await next.binding.download().catch(() => null);
    if (slot.next !== next) return;
    if (ready === null && next.binding.current()) return fail(slot, next);
    if (!ready) {
      slot.nextPoll = poll + Math.min(8, 2 ** slot.retries++);
      return;
    }
    next.stage = "downloaded";
    await advance(slot, next);
  }

  function wait(slot: Slot, next: Version) {
    if (!held(next.pin.id, slot)) return false;
    slot.waiting = !!running(slot);
    publish();
    return true;
  }

  async function advance(slot: Slot, next: Version) {
    if (next.stage === "downloading" || next.stage === "starting" || wait(slot, next)) return;
    if (next.stage === "downloaded") {
      if (!next.binding.current()) return;
      next.stage = "starting";
      spent.add(release(next.pin));
      const ui = await next.binding.activate().catch(() => null);
      if (slot.next !== next) return;
      if (!ui) return fail(slot, next);
      spent.delete(release(next.pin));
      next.source = { ...next.source, permissions: [...next.pin.actions], ...ui };
      next.stage = "started";
      if (wait(slot, next)) return;
    }
    const previous = slot.live;
    Object.assign(slot, { live: next, next: undefined, waiting: false, forced: false, failed: false });
    publish();
    setTimeout(() => previous?.binding.dispose(), 0);
  }

  function settle() {
    for (const slot of slots.values()) if (slot.next) void advance(slot, slot.next);
  }

  function sync(data: Installations) {
    poll++;
    approved = data.pins;
    for (const id of [...slots.keys()]) if (!approved.some(pin => pin.id === id)) remove(id);
    for (const pin of approved) {
      const slot = slots.get(pin.id) ?? { waiting: false, forced: false, failed: false, retries: 0, nextPoll: 0 };
      if (slot.next && !matching(slot.next.pin, pin)) {
        slot.next.binding.dispose();
        Object.assign(slot, { next: undefined, waiting: false, forced: false });
      }
      if (!slot.next) {
        if (spent.has(release(pin)) || (slot.live && matching(slot.live.pin, pin))) continue;
        Object.assign(slot, { next: create(pin), failed: false, retries: 0, nextPoll: 0 });
        slots.set(pin.id, slot);
      }
      if (slot.next) void (slot.next.stage === "downloading" ? download(slot, slot.next) : advance(slot, slot.next));
    }
    publish();
  }

  return {
    sync, settle,
    read: () => snapshot,
    sources: () => approved.map(pin => slots.get(pin.id)?.live?.source ?? extensionMetadata(pin)),
    dispose() {
      for (const id of [...slots.keys()]) remove(id);
      approved = [];
      snapshot = none;
    },
    waiting: (source: string) => snapshot.waiting.includes(source),
    open(source: string, notify: () => void) {
      const page = Symbol(source);
      pages.set(page, { source, notify });
      return () => {
        pages.delete(page);
        queueMicrotask(settle);
      };
    },
    update(source: string) {
      const slot = slots.get(source);
      if (!slot?.next) return;
      slot.forced = true;
      void advance(slot, slot.next);
    },
    hold(source: string) {
      const live = running(slots.get(source));
      if (!live?.binding.current()) throw unavailable();
      const hold = acquire(live, live.binding.signal, ended => live.holds.delete(ended));
      live.holds.add(hold);
      return hold;
    },
    report(source: string, id: string, recording: boolean, { signal, report }: Recorder) {
      const live = running(slots.get(source));
      const key = source + "/" + id;
      if (!recording) live?.recordings.get(key)?.release();
      else if (live && !live.recordings.has(key) && !signal().aborted) {
        live.recordings.set(key, acquire(live, AbortSignal.any([live.binding.signal, signal()]), () => {
          live.recordings.delete(key);
          report(key, false);
        }));
        report(key, true);
      }
    },
    sessions: (source: string, open: (id: string, title: string) => void) => running(slots.get(source))?.binding.sessions?.(open),
    current: () => access.confirmed() && [...slots.values()].some(running),
    active: (source: string) => !!running(slots.get(source)),
    access(source: string) {
      const live = running(slots.get(source));
      return {
        async discover(signal?: AbortSignal) {
          signal?.throwIfAborted();
          if (slots.get(source)?.live?.source.failed) return [];
          if (!live?.binding.current()) throw unavailable();
          return [...live.source.permissions];
        },
        async call(action: string, input?: unknown, signal?: AbortSignal, request?: string) {
          if (!live) throw unavailable();
          return live.binding.call(action, input, { signal, request });
        },
      };
    },
  };
}
