import {
  CLOUD_CHAT_MAX_FILES,
  CLOUD_CHAT_MAX_FILE_BYTES,
  cloudChatFileInfoSchema,
  cloudChatTurnSchema,
  type CloudChatFile,
  type CloudChatTurn,
} from "@openwork/types/den/remote-sessions";
import type { ComposerSessionState } from "../surface/composer-state-store";
import { resolveAttachmentFileMetadata } from "../sync/attachment-file-part";

const ATTACHMENT_MARKER = /\[attachment [^\]\r\n]+\]/g;

function encodeBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 3 * 8192;
  let data = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    data += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return data;
}

export async function prepareCloudDraft(
  submitted: Pick<ComposerSessionState, "draft" | "attachments" | "mentions">,
  resolved: string,
): Promise<CloudChatTurn> {
  const { attachments } = submitted;
  if (attachments.length > CLOUD_CHAT_MAX_FILES) {
    throw new Error(`Send up to ${CLOUD_CHAT_MAX_FILES} attachments at a time.`);
  }
  if (attachments.reduce((total, { file }) => total + file.size, 0) > CLOUD_CHAT_MAX_FILE_BYTES) {
    throw new Error("Attachments are over 20 MiB in total. Remove a file or choose a smaller one.");
  }

  const markers = new Set(submitted.draft.match(ATTACHMENT_MARKER));
  const text = resolved.replace(ATTACHMENT_MARKER, (marker) => markers.has(marker) ? "" : marker);
  const hasText = Boolean(text.trim());
  if (!hasText && !attachments.length) throw new Error("Write a message or attach a file before sending.");
  const prompt = hasText ? text : attachments.length === 1 ? "See the attached file." : "See the attached files.";
  if (!cloudChatTurnSchema.shape.prompt.safeParse(prompt).success) {
    throw new Error("This message is too long. Shorten it and try again.");
  }
  if (!attachments.length) return { prompt };

  const sources = attachments.map(({ file }) => {
    const { filename, mime } = resolveAttachmentFileMetadata(file);
    const metadata = cloudChatFileInfoSchema.safeParse({ name: filename, mime });
    if (!metadata.success) throw new Error("An attachment has an unsupported file name or type. Rename or replace it and try again.");
    return { file, metadata: metadata.data };
  });

  const files: CloudChatFile[] = [];
  for (const { file, metadata } of sources) {
    try {
      files.push({ ...metadata, data: encodeBase64(await file.arrayBuffer()) });
    } catch {
      throw new Error("Couldn’t read an attachment. Remove it and attach it again.");
    }
  }
  return { prompt, files };
}
