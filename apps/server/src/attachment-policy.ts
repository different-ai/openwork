import { ApiError } from "./errors.js";
import { readBoundedBody } from "./free-auto/http.js";

export function deniedAttachment() {
  return new ApiError(403, "attachments_denied", "Your organization does not allow attachments here.");
}

function hasFilePart(value: unknown): boolean {
  const pending = [value];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    for (const [key, item] of Object.entries(node)) {
      if (typeof item === "string") {
        if (/^(?:type|kind)$/i.test(key) && /^(?:file|image|attachment|image_url|input_file|input_image)$/i.test(item)) return true;
        if (/^(?:url|uri)$/i.test(key) && /^(?:data|file):/i.test(item.trim())) return true;
      }
      if (/^(?:attachments?|files?|images?|image_url|imagePreviews|inlineData|fileData|fileIds)$/i.test(key)
        && (Array.isArray(item) ? item.length : item)) return true;
      if (item && typeof item === "object") pending.push(item);
    }
  }
  return false;
}

export async function includesAttachment(request: Request, rawPath: string, engine: boolean) {
  if (["GET", "HEAD", "OPTIONS", "DELETE"].includes(request.method)) return false;
  let path: string;
  try { path = decodeURIComponent(rawPath).replace(/\/+/g, "/"); }
  catch { throw deniedAttachment(); }
  if (engine && /\/(?:upload|attachments?|files?\/upload)(?:\/|$)/i.test(path)) return true;
  if (!engine && /^\/workspace\/[^/]+\/(?:inbox|media\/analyze|files\/raw)\/?$/i.test(path)) return true;
  const inspect = engine ? /\/(?:sessions?|prompts?|messages?|queue|steer|commands?|turns?)(?:\/|$)/i.test(path)
    : /\/(?:ui-control\/request|sessions?|tasks?|prompts?|turns?|queue|steer|agents\/run)(?:\/|$)/i.test(path);
  if (!inspect || !request.body) return false;
  if (request.headers.get("content-encoding") || request.headers.get("content-type")?.includes("multipart/")) return true;
  try {
    const body = await readBoundedBody(request.clone().body, 16 * 1024 * 1024, request.signal);
    return body.length !== 0 && hasFilePart(JSON.parse(new TextDecoder().decode(body)));
  } catch { throw deniedAttachment(); }
}
