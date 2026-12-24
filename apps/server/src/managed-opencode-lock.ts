import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";

export const MANAGED_OPENCODE_LOCK_CHECK_MS = 30_000;

export interface ManagedOpencodeLock {
  changed(): Promise<boolean>;
  record(written: string): Promise<void>;
  clear(): Promise<void>;
}

function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function managedOpencodeLock(target: string): ManagedOpencodeLock {
  const marker = `${target}.managed`;
  return {
    async changed() {
      const recorded = await readFile(marker, "utf8").catch(() => null);
      if (recorded === null) return false;
      const current = await readFile(target, "utf8").catch(() => null);
      return current === null || fingerprint(current) !== recorded;
    },
    async record(written) {
      const next = fingerprint(written);
      const recorded = await readFile(marker, "utf8").catch(() => null);
      if (recorded !== next) await writeFile(marker, next, { mode: 0o600 });
    },
    async clear() {
      await rm(marker, { force: true });
    },
  };
}
