import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { ServerConfig } from "./types.js";
import { runtimeDbPath } from "./runtime-db.js";

const entrySchema = z.object({
  origin: z.string(), organizationId: z.string(), memberId: z.string(),
  mode: z.enum(["managed", "in_app"]), verified: z.boolean(),
});
type Entry = z.infer<typeof entrySchema>;
type Organization = Pick<Entry, "origin" | "organizationId">;

export function createDesktopUpdateModeCache(config: ServerConfig) {
  const path = `${runtimeDbPath(config)}.desktop-update-mode.json`;
  let pending: Promise<unknown> = Promise.resolve();
  function queue<T>(action: () => Promise<T>): Promise<T> {
    const next = pending.then(action, action);
    pending = next;
    return next;
  }
  async function readEntry() {
    return readFile(path, "utf8").then(text => entrySchema.safeParse(JSON.parse(text)).data ?? null).catch(() => null);
  }
  async function save(entry: Entry | null) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(entry), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
  return {
    read: (origin: string | null) => queue(async () => {
      const entry = await readEntry();
      return entry && entry.origin === origin && (entry.verified || entry.mode === "managed") ? entry.mode : null;
    }),
    begin: (organization: Organization) => queue(async () => {
      const entry = await readEntry();
      if (!entry) return;
      if (entry.origin !== organization.origin || entry.organizationId !== organization.organizationId) await save(null);
      else if (entry.verified) await save({ ...entry, verified: false });
    }),
    write: (entry: Omit<Entry, "verified" | "mode"> & { mode?: Entry["mode"] }) => queue(async () => {
      const previous = await readEntry();
      const known = previous?.origin === entry.origin && previous.organizationId === entry.organizationId ? previous : null;
      if (entry.mode === undefined && known?.mode === "managed") return;
      const next = { ...entry, mode: entry.mode ?? "in_app", verified: true };
      if (JSON.stringify(previous) !== JSON.stringify(next)) await save(next);
    }),
  };
}
