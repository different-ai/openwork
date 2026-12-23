import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";

/**
 * A member's standing approvals, exceptions and remembered sources, kept on this computer without a value.
 * Earlier exact approvals keep their original meaning; only a new approval covers a kind of place.
 *
 * One private file per verified account, so another member signing in on this computer inherits nothing. A file
 * that cannot be read as written is an error, never a grant.
 */

/** @typedef {{ baseUrl: string, organizationId: string, memberId: string }} PrivateValueAccount */
/** @typedef {{ id: string, command: string[], label: string, at: number }} RememberedCommand */
/** @typedef {{ id: string, key: string, site: string, field: string, command: string[], at: number }} StandingGrant */

/** @typedef {{ id: string, secret: string, name: string, command: string[], place: string, workspace?: string, at: number }} PlaceGrant */
/** @typedef {{ commands: RememberedCommand[], grants: StandingGrant[], places: PlaceGrant[], askAnyway: string[] }} StandingChoices */
const MAX_ROWS = 100;
const MAX_BYTES = 512_000;
const ID = /^[a-f0-9-]{36}$/;

/** @param {unknown} command @returns {command is string[]} */
const validCommand = (command) => Array.isArray(command) && command.length >= 1 && command.length <= 16
  && command.every((part) => typeof part === "string" && part.length <= 512) && command[0].length > 0 && command.join(" ").length <= 1000;
const validText = (text, max) => typeof text === "string" && text.length >= 1 && text.length <= max;
const validAt = (at) => typeof at === "number" && Number.isFinite(at) && at >= 0;

const commandKey = (command) => `command:${JSON.stringify(command)}`;
const validSecret = (key) => {
  if (!validText(key, 8000)) return false;
  if (key.startsWith("pasted:")) return validText(key.slice(7), 200);
  try {
    const argv = JSON.parse(key.slice(8));
    return validCommand(argv) && key === commandKey(argv);
  } catch { return false; }
};
const validPlace = (row) => {
  if (!row || !validCommand(row.command) || row.secret !== commandKey(row.command) || !validText(row.name, 600)) return false;
  if (row.place === "programs") return validText(row.workspace, 4096);
  if (!validText(row.place, 300) || !row.place.startsWith("site:") || row.place.includes("*") || row.workspace !== undefined) return false;
  try { return `site:${new URL(`https://${row.place.slice(5)}`).hostname}` === row.place; } catch { return false; }
};

/** @param {unknown} scope @returns {string | null} */
export function privateValueAccountKey(scope) {
  const account = /** @type {Partial<PrivateValueAccount> | null} */ (scope && typeof scope === "object" ? scope : null);
  if (!account || ![account.baseUrl, account.organizationId, account.memberId].every((value) => typeof value === "string" && value.length > 0 && value.length <= 2048)) return null;
  let url;
  try { url = new URL(/** @type {string} */ (account.baseUrl)); } catch { return null; }
  if (url.username || url.password || url.search || url.hash || !["https:", "http:"].includes(url.protocol)) return null;
  return createHash("sha256").update(JSON.stringify(["private-values", url.href.replace(/\/$/, ""), account.organizationId, account.memberId])).digest("hex");
}

/** @param {{ directory: string, now?: () => number }} input */
export function createPrivateValueStandingStore({ directory, now = Date.now }) {
  let writes = Promise.resolve();
  let revision = 0;
  const fileFor = (scope) => {
    const key = privateValueAccountKey(scope);
    if (!key) throw new Error("Sign in before keeping a private-value choice.");
    return path.join(directory, `${key}.json`);
  };
  /** @returns {Promise<StandingChoices>} */
  async function read(scope) {
    const file = fileFor(scope);
    let handle;
    try {
      const parent = await lstat(directory);
      if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error("The private-value store is not a private directory.");
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      if ((await handle.stat()).size > MAX_BYTES) throw new Error("Kept private-value choices are too large.");
      const data = JSON.parse(await handle.readFile("utf8"));
      const { commands, grants, places = [], askAnyway = [] } = data ?? {};
      if (data?.version !== 1 || ![commands, grants, places, askAnyway].every((rows) => Array.isArray(rows) && rows.length <= MAX_ROWS)
        || !places.every((row) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row?.id) && validPlace(row) && validAt(row.at)
          && Object.keys(row).every((key) => ["id", "secret", "name", "command", "place", "workspace", "at"].includes(key)))
        || new Set(places.map((row) => row.id)).size !== places.length || !askAnyway.every(validSecret)
        || !commands.every((entry) => ID.test(entry?.id) && validCommand(entry.command) && validText(entry.label, 200) && validAt(entry.at))
        || !grants.every((entry) => ID.test(entry?.id) && validText(entry.key, 8000) && validText(entry.site, 400) && validText(entry.field, 80) && validCommand(entry.command) && validAt(entry.at))) {
        throw new Error("Kept private-value choices are invalid. None was used.");
      }
      return {
        places: places.map(({ id, secret, name, command, place, workspace, at }) => ({ id, secret, name, command, place, ...(workspace ? { workspace } : {}), at })),
        askAnyway,
        commands: commands.map(({ id, command, label, at }) => ({ id, command: [...command], label, at })),
        grants: grants.map(({ id, key, site, field, command, at }) => ({ id, key, site, field, command: [...command], at })),
      };
    } catch (error) {
      if (error?.code === "ENOENT") return { commands: [], grants: [], places: [], askAnyway: [] };
      throw error;
    } finally { await handle?.close(); }
  }
  /** @template T @param {(state: StandingChoices) => T} mutate @returns {Promise<T>} */
  function write(scope, mutate) {
    const operation = writes.then(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const parent = await lstat(directory);
      if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error("The private-value store is not a private directory.");
      const state = await read(scope);
      const result = mutate(state);
      const contents = JSON.stringify({ version: 1, ...state });
      if (Object.values(state).some((rows) => rows.length > MAX_ROWS) || Buffer.byteLength(contents) > MAX_BYTES) throw new Error("Remove an old private-value choice first.");
      const file = fileFor(scope);
      const temporary = `${file}.${randomUUID()}.tmp`;
      let handle;
      try {
        handle = await open(temporary, "wx", 0o600);
        await handle.writeFile(contents, "utf8");
        await handle.sync();
        await handle.close(); handle = null;
        await rename(temporary, file);
        revision++;
      } finally { await handle?.close(); await rm(temporary, { force: true }); }
      return result;
    });
    writes = operation.then(() => undefined, () => undefined);
    return operation;
  }
  const same = (left, right) => left.length === right.length && left.every((part, index) => part === right[index]);
  return {
    get revision() { return revision; },
    /** @param {PrivateValueAccount} scope */
    async read(scope) { await writes; return read(scope); },
    /** Whether every one of `keys` was given "Always" by this account. @param {PrivateValueAccount} scope @param {string[]} keys */
    async covers(scope, keys) {
      await writes;
      if (!keys.length) return false;
      const { grants } = await read(scope);
      return keys.every((key) => grants.some((grant) => grant.key === key));
    },
    /**
     * Keeps "Always" for each exact row. @param {PrivateValueAccount} scope
     * @param {Array<{ key: string, site: string, field: string, command: string[] }>} rows @returns {Promise<StandingGrant[]>}
     */
    async grant(scope, rows) {
      if (!rows.length || !rows.every((row) => validText(row.key, 8000) && validText(row.site, 400) && validText(row.field, 80) && validCommand(row.command))) {
        throw new Error("This choice cannot be kept.");
      }
      return write(scope, (state) => {
        const added = [];
        for (const row of rows) {
          if (state.grants.some((grant) => grant.key === row.key)) continue;
          const grant = { id: randomUUID(), key: row.key, site: row.site, field: row.field, command: [...row.command], at: now() };
          state.grants.push(grant);
          added.push(grant);
        }
        return added;
      });
    },
    /** Ends one "Always", or every one with no id. @param {PrivateValueAccount} scope @param {string} [id] @returns {Promise<StandingGrant[]>} */
    async revoke(scope, id) {
      return write(scope, (state) => {
        const removed = state.grants.filter((grant) => id === undefined || grant.id === id);
        state.grants = state.grants.filter((grant) => !removed.includes(grant));
        return removed;
      });
    },
    /** @param {PrivateValueAccount} scope @param {Omit<PlaceGrant, 'id' | 'at'>[]} rows */
    async grantPlaces(scope, rows) {
      if (!rows.length || !rows.every(validPlace)) throw new Error("This choice cannot be kept.");
      return write(scope, (state) => {
        const added = [], grants = [];
        for (const { secret, name, command, place, workspace } of rows) {
          let row = state.places.find((row) => row.secret === secret && row.place === place && row.workspace === workspace);
          if (!row) {
            row = { id: randomUUID(), secret, name, command: [...command], place, ...(workspace ? { workspace } : {}), at: now() };
            state.places.push(row);
            added.push(row);
          }
          grants.push(row);
        }
        return { added, grants };
      });
    },
    /** @param {PrivateValueAccount} scope @param {string} [id] */
    async revokePlace(scope, id) {
      return write(scope, (state) => {
        const removed = state.places.filter((row) => id === undefined || row.id === id);
        state.places = state.places.filter((row) => !removed.includes(row));
        return removed;
      });
    },
    /** @param {PrivateValueAccount} scope @param {string[]} keys @param {boolean} on */
    async setAskAnyway(scope, keys, on) {
      if (!keys.length || !keys.every(validSecret)) throw new Error("This choice cannot be kept.");
      return write(scope, (state) => {
        const changed = [...new Set(keys)].filter((key) => state.askAnyway.includes(key) !== on);
        state.askAnyway = on ? [...state.askAnyway, ...changed] : state.askAnyway.filter((key) => !changed.includes(key));
        return changed;
      });
    },
    /** @param {PrivateValueAccount} scope @param {{ command: string[], label: string }} entry @returns {Promise<RememberedCommand | null>} */
    async remember(scope, entry) {
      if (!validCommand(entry.command) || !validText(entry.label, 200)) throw new Error("This command cannot be remembered.");
      return write(scope, (state) => {
        if (state.commands.some((known) => same(known.command, entry.command))) return null;
        const added = { id: randomUUID(), command: [...entry.command], label: entry.label, at: now() };
        state.commands.push(added);
        return added;
      });
    },
    /** @param {PrivateValueAccount} scope @param {string} id @returns {Promise<RememberedCommand | null>} */
    async forget(scope, id) {
      return write(scope, (state) => {
        const found = state.commands.find((entry) => entry.id === id) ?? null;
        state.commands = state.commands.filter((entry) => entry !== found);
        return found;
      });
    },
  };
}
