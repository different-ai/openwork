import { z } from "zod";
import { isHostedPhone, WEB_HANDOFFS_CLEARED } from "@/app/lib/gateway-runtime";
import { arrayBufferToBase64 } from "@/app/lib/openwork-server";
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { readWebHandoff, writeWebHandoff } from "@/react-app/kernel/web-chat-handoff";
import {
  getComposerSessionDraftScope, persistableComposerDraftText, useComposerStateStore,
  type ComposerSessionState,
} from "../surface/composer-state-store";
import { resolveAttachmentFileMetadata } from "./attachment-file-part";
import { cloudSessionDraftScope, storedPhoneDrafts } from "./draft-store";

const fileLimit = 2 * 1024 * 1024;
const storedParts = z.object({
  time: z.number(), draft: z.string(),
  files: z.array(z.object({
    id: z.string(), name: z.string(), type: z.string(), size: z.number().int().nonnegative(),
    path: z.string().optional(), modified: z.number(),
  })),
  pasted: z.array(z.object({
    id: z.string(), label: z.string(), text: z.string(), lines: z.number(), literal: z.literal(true).optional(),
  })),
});
const contents = z.array(z.object({ id: z.string(), data: z.string() }));
const partsKey = (key: string) => `parts:${key}`;
const bytesKey = (key: string) => `files:${key}`;

function owned(key: string) {
  const scope = cloudSessionDraftScope(getVerifiedDenIdentity());
  return !!scope && key.startsWith(`${encodeURIComponent(scope)}|`);
}

function rich(row?: ComposerSessionState) {
  return Boolean(row?.attachments.length || row?.pasteParts.length);
}

function forget(key: string) {
  writeWebHandoff(partsKey(key), null);
  writeWebHandoff(bytesKey(key), null);
}

async function storeFiles(key: string, attachments: ComposerSessionState["attachments"]) {
  if (attachments.reduce((n, item) => n + item.size, 0) > fileLimit) return false;
  try {
    const files = await Promise.all(attachments.map(async item => ({
      id: item.id, data: arrayBufferToBase64(await item.file.arrayBuffer()),
    })));
    if (!owned(key) || saving.get(key)?.attachments !== attachments) return false;
    return writeWebHandoff(bytesKey(key), files.length ? files : null);
  } catch {
    return false;
  }
}

const saving = new Map<string, { attachments: ComposerSessionState["attachments"]; ready: Promise<boolean> }>();

function saveParts(key: string, row: ComposerSessionState) {
  const files = row.attachments.map(({ id, name, file, size, path }) => ({
    id, name, type: file.type, size, path, modified: file.lastModified,
  }));
  const saved = writeWebHandoff(partsKey(key), { time: Date.now(), draft: row.draft, files, pasted: row.pasteParts });
  if (!saved) {
    forget(key);
    saving.delete(key);
    return false;
  }
  const previous = saving.get(key);
  if (previous && previous.attachments.length === files.length && previous.attachments.every((file, i) =>
    file.id === files[i].id && file.file === row.attachments[i].file)) return previous.ready;
  writeWebHandoff(bytesKey(key), null);
  const ready = storeFiles(key, row.attachments).then(saved => {
    if (!saved && saving.get(key)?.attachments === row.attachments) saving.delete(key);
    return saved;
  });
  saving.set(key, { attachments: row.attachments, ready });
  return ready;
}

export function startWebDraftParts() {
  if (!isHostedPhone()) return;
  const clear = () => {
    saving.clear();
    const state = useComposerStateStore.getState();
    for (const row of Object.values(state.sessions)) {
      for (const item of row.attachments) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    useComposerStateStore.setState({ sessions: {}, queuedDrafts: {}, failedDrafts: {}, pendingMessages: {}, pendingFocusSessionId: null });
  };
  window.addEventListener(WEB_HANDOFFS_CLEARED, clear);
  const stop = useComposerStateStore.subscribe(({ sessions }, previous) => {
    if (sessions === previous.sessions) return;
    for (const id of new Set([...Object.keys(sessions), ...Object.keys(previous.sessions)])) {
      const row = sessions[id];
      if (row === previous.sessions[id] || (!rich(row) && !rich(previous.sessions[id]))) continue;
      const key = getComposerSessionDraftScope(id) ?? id;
      if (!owned(key)) continue;
      if (rich(row)) void saveParts(key, row);
      else {
        saving.delete(key);
        forget(key);
      }
    }
  });
  return () => {
    stop();
    window.removeEventListener(WEB_HANDOFFS_CLEARED, clear);
    saving.clear();
  };
}

export async function webDraftsReady() {
  const state = useComposerStateStore.getState();
  const { sessions, queuedDrafts, failedDrafts, pendingMessages } = state;
  const drafts = storedPhoneDrafts();
  if (!drafts || Object.values(queuedDrafts).some(queue => queue.some(item => item.draft.attachments.length))
    || Object.values(failedDrafts).some(items => items.some(rich))
    || Object.values(pendingMessages).some(items => items.some(item => !item.settled && rich(item.composer)))) return false;
  for (const [id, row] of Object.entries(sessions)) {
    const key = getComposerSessionDraftScope(id) ?? id;
    if (!owned(key)) {
      if (rich(row)) return false;
      continue;
    }
    if ((drafts[key]?.text ?? "") !== persistableComposerDraftText(row.draft)) return false;
    if (!rich(row)) continue;
    if (!await saveParts(key, row) || !owned(key) || useComposerStateStore.getState().sessions !== sessions) return false;
    if (row.attachments.length) {
      const saved = readWebHandoff(bytesKey(key), contents);
      if (!saved || saved.length !== row.attachments.length || !row.attachments.every((file, i) => saved[i].id === file.id)) {
        saving.delete(key);
        if (!await saveParts(key, row)) return false;
      }
    }
  }
  const latest = useComposerStateStore.getState();
  return latest.sessions === sessions && latest.queuedDrafts === queuedDrafts && latest.failedDrafts === failedDrafts
    && latest.pendingMessages === pendingMessages;
}

export function restoreWebDraft(key: string, text: string): ComposerSessionState | undefined {
  if (!key || !isHostedPhone() || !owned(key)) return;
  const state = readWebHandoff(partsKey(key), storedParts);
  if (!state || persistableComposerDraftText(state.draft) !== text) return;
  const expired = Math.abs(Date.now() - state.time) > 3_600_000;
  const files = expired ? null : readWebHandoff(bytesKey(key), contents);
  let draft = state.draft;
  const attachments: ComposerSessionState["attachments"] = [];
  for (const item of state.files) {
    const token = `[attachment ${item.id}]`;
    if (!draft.includes(token)) continue;
    const saved = files?.find(row => row.id === item.id);
    try {
      if (!saved || item.size > fileLimit) throw new Error("missing_file");
      const bytes = Uint8Array.from(atob(saved.data), char => char.charCodeAt(0));
      if (bytes.length !== item.size) throw new Error("file_changed");
      const file = new File([bytes], item.name, { type: item.type, lastModified: item.modified });
      const { mime, kind } = resolveAttachmentFileMetadata(file);
      attachments.push({
        id: item.id, name: file.name, path: item.path, mimeType: mime, size: file.size, kind, file,
        previewUrl: kind === "image" ? URL.createObjectURL(file) : undefined,
      });
    } catch {
      draft = draft.replaceAll(token, () => `[Reattach ${item.name}]`);
    }
  }
  if (expired) {
    forget(key);
    for (const part of state.pasted) draft = draft.replaceAll(`[pasted text ${part.label}]`, "[Paste text again]");
  }
  return { draft, attachments, pasteParts: expired ? [] : state.pasted, mentions: {}, revertMessageId: null };
}
