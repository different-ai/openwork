import { useState } from "react";
import { buildFileActions } from "./build-file-actions";
import { useFileActionTrigger } from "./file-action-trigger";
import type { AttachmentFileActionController, FileActionController, FileActionTarget } from "./types";
import { useFileActionEditorState } from "./use-file-action-editor-state";

type AttachmentResolution = {
  url: string;
  filename?: string;
  controller: AttachmentFileActionController;
  promise: Promise<FileActionTarget>;
  resolved?: FileActionTarget;
};

export function useAttachmentActionMenu(part: { url: string; filename?: string }, controller?: AttachmentFileActionController) {
  const [resolution, setResolution] = useState<AttachmentResolution>();
  const normalized = controller?.normalizeAttachment(part);
  const current = resolution && resolution.url === part.url && resolution.filename === part.filename && resolution.controller === controller ? resolution : undefined;
  const target = current?.resolved ?? normalized;
  const editorState = useFileActionEditorState(controller, target);
  const actions = controller && target ? buildFileActions({ target, runtime: controller.runtime, surface: "attachment", editorState }) : [];
  const { handlers, menu } = useFileActionTrigger(actions.length > 0, () => {
    if (!controller || (normalized?.kind !== "reference" && normalized?.kind !== "scoped-file") || normalized.verification !== "unverified") return;
    const promise = controller.resolveReference(normalized).then(result => ({ ...result, name: normalized.name }), () => normalized);
    setResolution({ url: part.url, filename: part.filename, controller, promise });
    void promise.then(resolved => setResolution(previous => previous?.promise === promise ? { ...previous, resolved } : previous));
  }, part.url);
  const boundController: FileActionController | undefined = controller && current && !current.resolved ? {
    ...controller,
    async execute(actionTarget, intent) {
      const resolve = intent.kind === "preview" || intent.kind === "save-or-download";
      return controller.execute(resolve ? await current.promise : actionTarget, intent);
    },
  } : controller;
  return { target, actions, handlers, menu, boundController };
}
