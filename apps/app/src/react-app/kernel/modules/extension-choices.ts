import type { PersistentModel } from "@openwork/types/den/remote-sessions";
import type { ExtensionPin } from "@openwork/types/extensions";
import { matching, type ExtensionConnection, type Installations } from "./installed-extensions";

export type ExtensionChoice = PersistentModel & { current(): boolean };
type Entry = { pin: ExtensionPin; controller: AbortController; choices: ExtensionChoice[]; retries: number; nextPoll: number };

export function extensionChoices(connection: ExtensionConnection, confirmed: () => boolean, notify: () => void) {
  const entries = new Map<string, Entry>();
  let snapshot: ExtensionChoice[] = [];
  let poll = 0;

  function publish() {
    snapshot = [...entries.values()].flatMap(entry => entry.choices);
    notify();
  }

  async function load(entry: Entry) {
    if (entry.nextPoll > poll) return;
    entry.nextPoll = Infinity;
    const { signal } = entry.controller;
    const choices = await connection.behavior(entry.pin, signal).catch(() => []);
    if (signal.aborted) return;
    if (!choices) entry.nextPoll = poll + Math.min(8, 2 ** entry.retries++);
    else {
      entry.choices = choices.map(choice => ({ ...choice, current: () => !signal.aborted && confirmed() }));
      publish();
    }
  }

  return {
    read: () => snapshot,
    sync({ models }: Installations) {
      poll++;
      for (const [id, entry] of entries) {
        if (models.some(pin => matching(entry.pin, pin))) continue;
        entry.controller.abort();
        entries.delete(id);
        publish();
      }
      for (const pin of models) {
        const entry = entries.get(pin.id) ?? { pin, controller: new AbortController(), choices: [], retries: 0, nextPoll: 0 };
        entries.set(pin.id, entry);
        void load(entry);
      }
    },
    dispose() {
      for (const entry of entries.values()) entry.controller.abort();
      entries.clear();
      snapshot = [];
    },
  };
}
