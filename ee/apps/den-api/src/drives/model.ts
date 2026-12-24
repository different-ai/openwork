import { createHash } from "node:crypto"

export const MANAGED_LIMIT = 100 * 1024 ** 2
export const PROXY_LIMIT = 32 * 1024 ** 2
export const DIRECT_LIMIT = 512 * 1024 ** 2
export const TOOL_LIMIT = 8 * 1024 ** 2
export const UPLOAD_TTL = 15 * 60_000

export class DriveError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 413 | 503, message: string) {
    super(message)
  }
}

export const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex")
export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)
export const ordinary = (kind: string) => kind === "file" || kind === "folder"

export function drivePath(raw: string, allowRoot = false) {
  const path = raw.normalize("NFC")
  if (!path && allowRoot) return path
  const parts = path.split("/")
  if (Buffer.byteLength(path) > 512 || parts.length > 32 || parts.some((part) =>
    !part || part.trim() !== part || part.startsWith(".") || /[\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(part) || Buffer.byteLength(part) > 255)) {
    throw new DriveError(400, "Use a shorter name without a leading dot, extra spaces or empty folders.")
  }
  return path
}

export function normalizePrefix(value: string) {
  const prefix = value.trim().replace(/^\/+|\/+$/g, "")
  if (prefix && (prefix.length > 160 || prefix.split("/").some(part => !/^[a-zA-Z0-9_.-]+$/.test(part) || part === "." || part === ".."))) {
    throw new DriveError(400, "Use letters, numbers, dots, hyphens and underscores in the storage path.")
  }
  return prefix
}

export function inFolder(path: string, folder: string) {
  return !path.startsWith(".") && (!folder || path === folder || path.startsWith(folder + "/"))
}

type Entry = { path: string; kind: string; id: string }
export function checkChange(files: Entry[], path: string, expected: string | null) {
  const parent = parentOf(path)
  if (parent && !files.some(file => file.path === parent && file.kind === "folder")) {
    throw new DriveError(409, "Open an existing folder and try again.")
  }
  const current = files.find(file => file.path === path)
  if ((current?.id ?? null) !== expected || current?.kind === "folder") {
    throw new DriveError(409, "This name is in use or the file changed. Refresh Drive before saving.")
  }
  return current
}

export function publicItem(row: Entry & {
  sizeBytes: number; updatedAt: Date; title: string | null; preview: string | null; resourceId: string | null; syncToken?: string | null; syncAt?: Date | null; expiresAt?: Date | null
}) {
  return {
    id: row.id, kind: row.kind, title: row.title ?? nameOf(row.path),
    path: ordinary(row.kind) ? row.path : null, preview: row.preview, resourceId: row.resourceId,
    sync: row.syncToken ? (!row.expiresAt && row.syncAt && row.syncAt.getTime() > Date.now() ? "retrying" : "saving") : null,
    sizeBytes: row.sizeBytes, updatedAt: row.updatedAt.toISOString(),
  }
}
