import { useSyncExternalStore } from "react";
import type { FileActionTarget, FileEditorSaveState } from "./types";

export type FileActionEditorState = {
  getEditorState: (target: FileActionTarget) => FileEditorSaveState | undefined;
  subscribeEditorState: (listener: () => void) => () => void;
};

const noSubscription = () => () => {};
const noState = () => undefined;

export function useFileActionEditorState(controller: FileActionEditorState | undefined, target: FileActionTarget | undefined) {
  return useSyncExternalStore(controller?.subscribeEditorState ?? noSubscription,
    () => target ? controller?.getEditorState(target) : undefined, noState);
}
