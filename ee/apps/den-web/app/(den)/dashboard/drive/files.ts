import { z } from "zod";
import { getRequestError, requestJson, requestResponse } from "../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";

const file = z.object({
  id: z.string(), title: z.string(), sizeBytes: z.number(), updatedAt: z.string(),
  path: z.string().nullable(), preview: z.string().nullable(), resourceId: z.string().nullable(), sync: z.string().nullable(),
  kind: z.enum(["file", "folder", "artifact", "agent", "workbot", "workspace"]),
});
const approval = z.object({
  id: z.string(), path: z.string(), action: z.enum(["list", "download", "upload", "mkdir"]),
  sizeBytes: z.number(), replacing: z.boolean(), expiresAt: z.string(),
});
const assets = z.object({ items: z.array(file), nextCursor: z.string().nullable() });
const artifactPreview = z.object({
  title: z.string(), description: z.string().nullable(), text: z.string(), collections: z.array(z.string()),
  appBytes: z.number(), databaseBytes: z.number(), savedAt: z.string().nullable(), sync: z.string().nullable(),
});
const workspaceFile = z.object({
  path: z.string(), mtimeMs: z.number(), size: z.number(), expectedVersion: z.string().nullable(),
});
const workspace = z.object({ workspaceId: z.string(), incomplete: z.boolean(), nextCursor: z.string().nullable(), items: z.array(workspaceFile) });
export type WorkspaceFile = z.infer<typeof workspaceFile>;
const listing = z.object({
  nextCursor: z.string().nullable().default(null), items: z.array(file), approvals: z.array(approval), usedBytes: z.number(), reservedBytes: z.number(),
  quotaBytes: z.number(), maxFileBytes: z.number(), directUploads: z.boolean(),
});
export type DriveItem = z.infer<typeof file>;
export type Listing = z.infer<typeof listing>;

export function formatBytes(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return (bytes / 1024 ** index).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + units[index];
}

export function consentText(request: z.infer<typeof approval>) {
  const name = request.path || "My Drive";
  switch (request.action) {
    case "list": return `Show the names and sizes in “${name}” to this chat once.`;
    case "download": return `Send “${name}” (${formatBytes(request.sizeBytes)}) to this chat once.`;
    case "mkdir": return `Let this chat create the folder “${name}”.`;
    case "upload": return request.replacing
      ? `Let this chat replace “${name}” with ${formatBytes(request.sizeBytes)}. The current version will be lost.`
      : `Let this chat save “${name}” (${formatBytes(request.sizeBytes)}) to My Drive.`;
  }
}

export function driveClient(orgId: string) {
  const headers = { [ORG_SCOPE_HEADER]: orgId };
  async function change(path: string, method: string, body?: unknown) {
    const { payload, response } = await requestJson("/v1/drive/" + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }, 90_000);
    if (!response.ok) throw getRequestError(payload, response, "Couldn’t save changes. Refresh My Drive and try again.");
    return payload;
  }
  return {
    async list(path: string, signal: AbortSignal, cursor?: string, q?: string) {
      const { response, payload } = await requestJson("/v1/drive?" + new URLSearchParams({ path, limit: "100", ...(cursor && { cursor }), ...(q && { q }) }), { headers, signal });
      if (!response.ok) throw getRequestError(payload, response, "Couldn’t open this folder. Try again.");
      const parsed = listing.safeParse(payload);
      if (!parsed.success) throw new Error("Couldn’t open this folder. Refresh My Drive.");
      return parsed.data;
    },
    async upload(folder: string, source: File, drive: Listing, version?: string) {
      if (source.size > drive.maxFileBytes) throw new Error("Choose a file up to " + formatBytes(drive.maxFileBytes) + ".");
      const path = [folder, source.name].filter(Boolean).join("/");
      const input = { path, ...(version && { expectedVersion: version }) };
      if (!drive.directUploads || !source.size) {
        const { response, payload } = await requestJson("/v1/drive/files?" + new URLSearchParams(input), {
          method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: source,
        }, 120_000);
        if (!response.ok) throw getRequestError(payload, response, "Couldn’t upload this file. Try again.");
        return;
      }
      const staged = z.object({ id: z.string(), url: z.string() }).parse(await change("uploads", "POST", { ...input, sizeBytes: source.size }));
      try {
        const response = await fetch(staged.url, {
          method: "PUT", body: source, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(600_000),
        });
        if (!response.ok) throw new Error();
      } catch {
        await change("uploads/" + staged.id, "DELETE").catch(() => undefined);
        throw new Error("Direct upload failed. Check the bucket’s CORS rules or ask an admin to turn off direct uploads.");
      }
      try {
        await change("uploads/" + staged.id + "/complete", "POST");
      } catch (error) {
        await change("uploads/" + staged.id, "DELETE").catch(() => undefined);
        throw error;
      }
    },
    async assets(folderId: string, signal: AbortSignal, cursor: string) {
      const params = new URLSearchParams({ limit: "100", ...(cursor && { cursor }) });
      const { response, payload } = await requestJson("/v1/drive/packages/" + folderId + "?" + params, { headers, signal });
      const parsed = assets.safeParse(payload);
      if (!response.ok || !parsed.success) throw new Error("Couldn’t load saved files. Try again.");
      return parsed.data;
    },
    async artifact(folderId: string, signal: AbortSignal) {
      const { response, payload } = await requestJson("/v1/drive/packages/" + folderId + "/artifact", { headers, signal });
      if (!response.ok) throw getRequestError(payload, response, "Couldn’t open this artifact.");
      const parsed = artifactPreview.safeParse(payload);
      if (!parsed.success) throw new Error("Couldn’t load the artifact preview.");
      return parsed.data;
    },
    async workspace(folderId: string, signal: AbortSignal, q: string, cursor: string) {
      const params = new URLSearchParams({ limit: "100", ...(q && { q }), ...(cursor && { cursor }) });
      const { response, payload } = await requestJson("/v1/drive/packages/" + folderId + "/workspace?" + params, { headers, signal }, 50_000);
      if (!response.ok) throw getRequestError(payload, response, "Open your web workspace and try again.");
      const parsed = workspace.safeParse(payload);
      if (!parsed.success) throw new Error("Couldn’t load files from the workspace.");
      return parsed.data;
    },
    saveCopy: (folderId: string, workspaceId: string, file: WorkspaceFile) =>
      change("packages/" + folderId + "/workspace", "POST", { workspaceId, ...file }),
    removeCopy: (folderId: string, fileId: string) => change("packages/" + folderId + "/workspace/" + fileId, "DELETE"),
    async download(item: DriveItem, folderId?: string) {
      const parent = folderId ? "packages/" + folderId + "/" : "";
      const response = await requestResponse("/v1/drive/" + parent + "files/" + item.id, { headers }, 120_000);
      if (!response.ok) throw new Error("This file is unavailable. Refresh My Drive and try again.");
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.title;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    mkdir: (path: string) => change("folders", "POST", { path }),
    remove: (id: string) => change("files/" + id, "DELETE"),
    decide: (id: string, allow: boolean) => change("approvals/" + id, "POST", { allow }),
  };
}
