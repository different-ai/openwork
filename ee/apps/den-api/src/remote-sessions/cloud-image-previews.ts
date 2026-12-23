import { CLOUD_CHAT_INLINE_BASE64_LIMIT, CLOUD_CHAT_PREVIEW_BASE64_LIMIT, isCloudChatImage, type CloudChatFile } from "@openwork/types/den/remote-sessions"

export async function cloudImagePreviews(files: CloudChatFile[], signal?: AbortSignal) {
  const images = files.filter(file => isCloudChatImage(file.mime))
  if (images.reduce((size, file) => size + file.data.length, 0) <= CLOUD_CHAT_INLINE_BASE64_LIMIT) return
  const { default: sharp } = await import("sharp")
  const allowance = Math.floor(CLOUD_CHAT_PREVIEW_BASE64_LIMIT / images.length)
  const previews: (string | null)[] = files.map(() => null)
  for (const [index, file] of files.entries()) {
    if (!isCloudChatImage(file.mime) || file.data.length <= allowance) continue
    const bytes = Buffer.from(file.data, "base64")
    const image = sharp(bytes, { limitInputPixels: 40_000_000 })
    const { format } = await image.metadata()
    if (!["png", "jpeg", "webp", "gif"].includes(format)) throw new Error("Unsupported image format")
    for (const edge of [2048, 1440, 960, 640, 384, 256]) {
      signal?.throwIfAborted()
      const data = await image.clone()
        .autoOrient().resize(edge, edge, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "white" }).jpeg({ quality: 82 }).toBuffer()
      if (Math.ceil(data.length / 3) * 4 <= allowance) {
        previews[index] = data.toString("base64")
        break
      }
    }
    if (!previews[index]) throw new Error("Image preview exceeds the Cloud chat limit")
  }
  return previews
}
