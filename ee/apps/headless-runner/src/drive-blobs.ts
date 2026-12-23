import type { BlobStore } from "./blobs.js"
import type { DenCallbackConfig } from "./config.js"

export const drivePrefix = "drive/"

// Persist the choice on each file, so enabling Drive never changes how older files are read.
export function withDriveFiles(base: BlobStore, den?: DenCallbackConfig, send: typeof fetch = fetch): BlobStore {
  async function request(operation: "read" | "write" | "delete", key: string, body?: Uint8Array<ArrayBuffer>) {
    if (!den) throw new Error("drive_callback_unavailable")
    const [, id, ...path] = key.split("/")
    const url = new URL("/v1/headless/drive/" + encodeURIComponent(id), den.denApiUrl)
    url.searchParams.set("operation", operation)
    url.searchParams.set("key", path.join("/"))
    const response = await send(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(90_000),
      headers: { authorization: "Bearer " + den.callbackToken, "content-type": "application/octet-stream" },
      body,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error("drive_file_" + response.status)
    }
    return response
  }
  return {
    ...base,
    async put(key, bytes, type) {
      if (!key.startsWith(drivePrefix)) return base.put(key, bytes, type)
      await request("write", key, bytes)
    },
    async get(key) {
      if (!key.startsWith(drivePrefix)) return base.get(key)
      const response = await request("read", key)
      return response.status === 204 ? null : new Uint8Array(await response.arrayBuffer())
    },
    async delete(key) {
      if (!key.startsWith(drivePrefix)) return base.delete(key)
      await request("delete", key)
    },
  }
}
