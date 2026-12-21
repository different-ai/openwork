import { constants } from "node:fs";
import { access, lstat, mkdir, open, readFile, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { openworkServerDataDir } from "@openwork/paths";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuditEntry } from "./types.js";

const appendFlags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT;
const privateOpenFlags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export function auditLogPath(workspaceId: string): string {
  return join(openworkServerDataDir(), "audit", `${workspaceId}.jsonl`);
}

export function legacyAuditLogPath(workspaceRoot: string): string {
  return join(workspaceRoot, ".opencode", "openwork", "audit.jsonl");
}

function fallbackAuditLogPath(workspaceId: string): string {
  return join(openworkServerDataDir(), `audit-fallback-${encodeURIComponent(workspaceId)}.jsonl`);
}

function fsCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function isPermissionError(error: unknown): boolean {
  return fsCode(error) === "EACCES" || fsCode(error) === "EPERM";
}

async function assertPrivateFallbackRoot(path: string): Promise<void> {
  const root = await lstat(dirname(path));
  if (!root.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o022) !== 0) {
    throw new Error("Unsafe audit fallback directory");
  }
}

async function assertPrivateFallbackFile(file: FileHandle): Promise<void> {
  const stat = await file.stat();
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
    throw new Error("Unsafe audit fallback file");
  }
}

async function openAuditForAppend(path: string): Promise<FileHandle> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  return open(path, appendFlags, 0o600);
}

async function isReadableOrMissing(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch (error) {
    if (fsCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function appendFallback(primary: string, workspaceRoot: string, workspaceId: string, line: string): Promise<void> {
  if (!(await isReadableOrMissing(primary))) {
    await isReadableOrMissing(legacyAuditLogPath(workspaceRoot));
  }

  const path = fallbackAuditLogPath(workspaceId);
  await assertPrivateFallbackRoot(path);
  const file = await open(path, appendFlags | privateOpenFlags, 0o600);
  try {
    await assertPrivateFallbackFile(file);
    await file.writeFile(line, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  if (process.platform === "linux") {
    const directory = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | privateOpenFlags);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}

export async function recordAudit(workspaceRoot: string, entry: AuditEntry): Promise<void> {
  const workspaceId = entry.workspaceId?.trim();
  const path = workspaceId ? auditLogPath(workspaceId) : legacyAuditLogPath(workspaceRoot);
  const line = JSON.stringify(entry) + "\n";
  let file: FileHandle;
  try {
    file = await openAuditForAppend(path);
  } catch (error) {
    if (!workspaceId || !process.getuid || !isPermissionError(error)) throw error;
    try {
      await appendFallback(path, workspaceRoot, workspaceId, line);
    } catch (fallbackError) {
      if (!isPermissionError(fallbackError)) throw fallbackError;
      throw new ApiError(
        500,
        "audit_write_failed",
        "OpenWork could not save the audit entry. Check the server data directory permissions and verify whether the change already applied before retrying.",
      );
    }
    console.warn("[audit] Primary journal is not writable; entry recorded in the private fallback journal.");
    return;
  }
  try {
    await file.writeFile(line, "utf8");
  } finally {
    await file.close();
  }
}

async function readOptionalAudit(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (fsCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function readFallbackAudit(workspaceId: string): Promise<string | null> {
  if (!process.getuid) return null;
  const path = fallbackAuditLogPath(workspaceId);
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | privateOpenFlags);
  } catch (error) {
    if (fsCode(error) === "ENOENT") return null;
    throw error;
  }
  try {
    await assertPrivateFallbackRoot(path);
    await assertPrivateFallbackFile(file);
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

const auditEntrySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  actor: z.object({
    type: z.enum(["remote", "host"]),
    clientId: z.string().optional(),
    tokenHash: z.string().optional(),
    scope: z.enum(["owner", "collaborator", "viewer"]).optional(),
  }),
  action: z.string(),
  target: z.string(),
  summary: z.string(),
  timestamp: z.number(),
});

function parseNewestFirst(content: string | null, limit: number): AuditEntry[] {
  const entries: AuditEntry[] = [];
  const lines = (content ?? "").trim().split("\n");
  for (let i = lines.length - 1; i >= 0 && entries.length < limit; i -= 1) {
    if (!lines[i]) continue;
    try {
      const entry = auditEntrySchema.safeParse(JSON.parse(lines[i]));
      if (entry.success) entries.push(entry.data);
    } catch {
      continue;
    }
  }
  return entries;
}

export async function readLastAudit(workspaceRoot: string, workspaceId: string): Promise<AuditEntry | null> {
  return (await readAuditEntries(workspaceRoot, workspaceId, 1))[0] ?? null;
}

export async function readAuditEntries(
  workspaceRoot: string,
  workspaceId: string,
  limit = 50,
): Promise<AuditEntry[]> {
  try {
    const primary = await readOptionalAudit(auditLogPath(workspaceId));
    const cap = Math.max(1, limit);
    const fallback = parseNewestFirst(await readFallbackAudit(workspaceId), cap);
    if (primary === null) {
      if (fallback.length >= cap) return fallback;
      const legacy = await readOptionalAudit(legacyAuditLogPath(workspaceRoot));
      return [...fallback, ...parseNewestFirst(legacy, cap - fallback.length)];
    }
    const entries = parseNewestFirst(primary, cap);
    if (!fallback.length) return entries;
    return [...entries, ...fallback].sort((a, b) => b.timestamp - a.timestamp).slice(0, cap);
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    throw new ApiError(500, "audit_read_failed", "OpenWork could not read the audit history. Check that the audit storage is accessible to the OpenWork server.");
  }
}
