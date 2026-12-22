export const WORKSPACE_INBOX_ROOT = ".opencode/openwork/inbox";

export function isChatAttachmentUrl(url: string) {
  return url.startsWith("file://") && url.includes(`/${WORKSPACE_INBOX_ROOT}/chat-attachments/`);
}
