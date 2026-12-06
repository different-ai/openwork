import { CONVERSATION_REFERENCES_MAX, type ConversationReference } from "@openwork/types/conversation-references";
import type { WorkbotCorrectionReference, WorkbotViewContext } from "@openwork/types/workbot-context";
import type { WorkbotAttachment, WorkbotFile } from "./data";
import { WorkbotSendError } from "./data";
import type { WorkbotAccessReason } from "@openwork/types/den/workbot-settings";
import { isHeic, isImage, uploadableFiles } from "./images";

export type Upload = {
  key: string;
  file: File;
  previewUrl: string | null;
  loaded: number;
  status: "uploading" | "done" | "failed";
  error: string | null;
  saved: WorkbotFile | null;
};

export type Pending = {
  id: string;
  text: string;
  context?: WorkbotViewContext;
  references: ConversationReference[];
  teachingId?: string;
  teachingStepId?: number;
  sentAt: number;
  uploads: Upload[];
  attachments: WorkbotAttachment[];
  correctionOf?: string;
  correctionReference?: WorkbotCorrectionReference;
  failed: string | null;
  accessIssue?: WorkbotAccessReason;
};

type Snapshot = { text: string; uploads: Upload[]; references: ConversationReference[]; pending: Pending[] };
type Uploader = (file: File, progress: (loaded: number) => void, signal: AbortSignal) => Promise<WorkbotFile>;
type Sender = (entry: Pending, attachments: string[]) => Promise<unknown>;

/** One owner per identity and chat, above keyed screens. Files, progress and send identity travel together. */
export function createComposerState(uploadFile: Uploader) {
  let state: Snapshot = { text: "", uploads: [], references: [], pending: [] };
  const listeners = new Set<() => void>();
  const waiters = new Map<string, { promise: Promise<WorkbotFile | null>; controller: AbortController }>();
  const sending = new Set<string>();
  const previewUrls = new Set<string>();
  const publish = (next: Snapshot) => { state = next; for (const listener of listeners) listener(); };
  const updateUpload = (key: string, patch: Partial<Upload>) => {
    const update = (uploads: Upload[]) => uploads.some(upload => upload.key === key) ? uploads.map(upload => upload.key === key ? { ...upload, ...patch } : upload) : uploads;
    const pending = state.pending.map(entry => { const uploads = update(entry.uploads); return uploads === entry.uploads ? entry : { ...entry, uploads }; });
    publish({ ...state, uploads: update(state.uploads), pending: pending.some((entry, index) => entry !== state.pending[index]) ? pending : state.pending });
  };
  const start = (upload: Upload) => {
    if (upload.saved || waiters.has(upload.key)) return;
    const controller = new AbortController();
    updateUpload(upload.key, { status: "uploading", error: null, loaded: 0 });
    const promise = uploadFile(upload.file, loaded => updateUpload(upload.key, { loaded }), controller.signal)
      .then(saved => { updateUpload(upload.key, { status: "done", saved, loaded: upload.file.size }); return saved; })
      .catch((error: unknown) => {
        updateUpload(upload.key, { status: "failed", error: error instanceof Error ? error.message : "Couldn't upload." });
        return null;
      });
    waiters.set(upload.key, { promise, controller });
  };
  const release = (upload: Upload) => {
    waiters.get(upload.key)?.controller.abort();
    waiters.delete(upload.key);
    if (upload.previewUrl) { URL.revokeObjectURL(upload.previewUrl); previewUrls.delete(upload.previewUrl); }
  };
  let disposed = false;
  const addFiles = (files: File[]) => {
    if (disposed) return;
    const added: Upload[] = files.map(file => ({ key: crypto.randomUUID(), file,
      previewUrl: isImage(file.type) ? URL.createObjectURL(file) : null,
      loaded: 0, status: "uploading", error: null, saved: null }));
    for (const upload of added) if (upload.previewUrl) previewUrls.add(upload.previewUrl);
    publish({ ...state, uploads: [...state.uploads, ...added] });
    for (const upload of added) start(upload);
  };
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    setText: (text: string) => publish({ ...state, text }),
    add: (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.some(isHeic)) void uploadableFiles(list).then(addFiles);
      else addFiles(list);
    },
    retryUpload: (key: string) => {
      const upload = state.uploads.find(upload => upload.key === key);
      if (!upload || upload.status !== "failed" || upload.saved) return;
      waiters.delete(key);
      start(upload);
    },
    removeUpload: (key: string) => {
      const upload = state.uploads.find(upload => upload.key === key);
      if (upload) release(upload);
      publish({ ...state, uploads: state.uploads.filter(upload => upload.key !== key) });
    },
    addReference: (reference: ConversationReference) => {
      if (state.references.some(item => item.key === reference.key) || state.references.length >= CONVERSATION_REFERENCES_MAX) return;
      publish({ ...state, references: [...state.references, reference] });
    },
    removeReference: (key: string) => {
      if (!state.references.some(item => item.key === key)) return;
      publish({ ...state, references: state.references.filter(item => item.key !== key) });
    },
    enqueue: ({ keepDraft = false, ...input }: { id: string; text: string; context?: WorkbotViewContext; references?: ConversationReference[]; teachingId?: string; teachingStepId?: number; correctionOf?: string; correctionReference?: WorkbotCorrectionReference; attachments?: WorkbotAttachment[]; keepDraft?: boolean }) => {
      const separate = keepDraft || input.correctionOf !== undefined;
      const entry: Pending = { ...input, references: input.references ?? (separate ? [] : state.references), attachments: input.attachments ?? [], sentAt: Date.now(),
        uploads: separate ? [] : state.uploads, failed: null };
      publish({ ...state, ...(separate ? {} : { text: "", uploads: [], references: [] }), pending: [...state.pending, entry] });
      return entry.id;
    },
    send: async (id: string, sender: Sender, retry = false) => {
      const entry = state.pending.find(entry => entry.id === id);
      if (!entry || sending.has(id)) return;
      sending.add(id);
      publish({ ...state, pending: state.pending.map(entry => {
        if (entry.id !== id) return entry;
        const next = { ...entry, failed: null };
        delete next.accessIssue;
        return next;
      }) });
      try {
        if (retry) for (const upload of entry.uploads) {
          if (upload.status !== "failed" || upload.saved) continue;
          waiters.delete(upload.key);
          start(upload);
        }
        const saved = await Promise.all(entry.uploads.map(upload => upload.saved ? Promise.resolve(upload.saved) : waiters.get(upload.key)?.promise ?? Promise.resolve(null)));
        if (!state.pending.some(entry => entry.id === id)) return;
        if (saved.some(file => !file)) throw new Error("A file didn't upload. Send again to retry it.");
        await sender(entry, [...entry.attachments.map(file => file.id), ...saved.flatMap(file => file ? [file.id] : [])]);
      } catch (error: unknown) {
        publish({ ...state, pending: state.pending.map(entry => entry.id === id ? { ...entry, failed: error instanceof Error ? error.message : "That didn't send.", ...(error instanceof WorkbotSendError && error.accessReason ? { accessIssue: error.accessReason } : {}) } : entry) });
      } finally { sending.delete(id); }
    },
    acknowledge: (ids: ReadonlySet<string>) => {
      if (!state.pending.some(entry => ids.has(entry.id))) return;
      for (const entry of state.pending) if (ids.has(entry.id)) for (const upload of entry.uploads) waiters.delete(upload.key);
      publish({ ...state, pending: state.pending.filter(entry => !ids.has(entry.id)) });
    },
    dispose: () => {
      disposed = true;
      for (const upload of [...state.uploads, ...state.pending.flatMap(entry => entry.uploads)]) release(upload);
      for (const url of previewUrls) URL.revokeObjectURL(url);
      previewUrls.clear();
      state = { text: "", uploads: [], references: [], pending: [] };
      listeners.clear();
    },
  };
}
export type ComposerState = ReturnType<typeof createComposerState>;
