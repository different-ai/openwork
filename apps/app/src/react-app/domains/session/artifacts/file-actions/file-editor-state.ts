import { create } from "zustand";
import type { FileActionScope, FileEditorSaveState } from "@/components/ui/file-actions/types";

export type FileEditorIdentity = {
  runtimeKey: string;
  workspaceId: string;
  scope: FileActionScope;
  path: string;
  conversationSessionId?: string;
};

export function fileEditorStateKey({ runtimeKey, workspaceId, scope, path, conversationSessionId }: FileEditorIdentity): string {
  return JSON.stringify([runtimeKey, workspaceId, scope, path, scope === "conversation" ? conversationSessionId : null]);
}

type EditorRegistry = {
  entries: ReadonlyMap<string, FileEditorSaveState>;
  setFileState: (identity: FileEditorIdentity, state: FileEditorSaveState | undefined) => void;
};

export const useFileEditorState = create<EditorRegistry>((set) => ({
  entries: new Map(),
  setFileState: (identity, state) => set((current) => {
    const key = fileEditorStateKey(identity);
    const next = state?.status === "clean" ? undefined : state;
    if (current.entries.get(key) === next) return current;
    const entries = new Map(current.entries);
    if (next) entries.set(key, next);
    else entries.delete(key);
    return { entries };
  }),
}));

export function getFileEditorState(identity: FileEditorIdentity): FileEditorSaveState | undefined {
  return useFileEditorState.getState().entries.get(fileEditorStateKey(identity));
}
