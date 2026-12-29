/** @jsxImportSource react */
import { useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { buildFileActions } from "@/components/ui/file-actions/build-file-actions";
import { FileActionMenu } from "@/components/ui/file-actions/file-action-menu";
import type { FileActionController, FileActionTarget } from "@/components/ui/file-actions/types";
import { t } from "@/i18n";
import type { OpenTargetFileActionController } from "@/lib/target-provider";
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";

const noEditorState = () => undefined;
const noEditorSubscription = () => () => {};
const copyText = (value: string) => navigator.clipboard.writeText(value);
const clientlessController: FileActionController = {
  runtime: { runtimeKey: "clientless-markdown", origin: "unknown", desktop: false, workspaceAvailable: false },
  loadCompatibleApps: async () => [],
  copyText,
  async execute(target, intent) {
    try {
      if (target.kind === "reference" && intent.kind === "copy-path") {
        await copyText(target.reference);
        return true;
      }
    } catch {
      toast.error(t("file_actions.action_failed"));
    }
    return false;
  },
};

export function markdownFileActionTarget(controller: OpenTargetFileActionController | undefined, target: OpenTarget, reference?: string): FileActionTarget {
  if (controller) return controller.normalizeTarget(target, reference);
  return { kind: "reference", reference: reference ?? target.value, name: target.name, preview: target.preview, verification: "unverified" };
}

export type MarkdownFileMenuState = {
  target: FileActionTarget;
  anchor: { getBoundingClientRect: () => DOMRect };
  restoreFocus: () => HTMLElement | false;
  resolution?: Promise<FileActionTarget>;
  owner: string;
};

export function LinkActionMenu({ menu, controller, onClose }: {
  menu: MarkdownFileMenuState;
  controller?: OpenTargetFileActionController;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  const restoreFocus = useRef(true);
  const { target } = menu;
  const editorState = useSyncExternalStore(controller?.subscribeEditorState ?? noEditorSubscription,
    () => controller?.getEditorState(target), noEditorState);
  const boundController = controller ?? clientlessController;
  const actions = buildFileActions({ target, runtime: boundController.runtime, surface: "markdown", editorState });
  const menuController: FileActionController = {
    ...boundController,
    execute: async (current, intent) => {
      const requiresResolution = intent.kind === "preview" || intent.kind === "save-or-download";
      const resolved = requiresResolution && menu.resolution ? await menu.resolution : current;
      return boundController.execute(resolved, intent);
    },
  };

  return <FileActionMenu
    open={open}
    modal={false}
    target={target}
    controller={menuController}
    actions={actions}
    contentProps={{ anchor: menu.anchor, finalFocus: false }}
    onOpenChange={(next, details) => {
      restoreFocus.current = details.reason !== "outside-press" && details.reason !== "focus-out";
      setOpen(next);
    }}
    onOpenChangeComplete={(next) => {
      if (next) return;
      if (restoreFocus.current) {
        const element = menu.restoreFocus();
        if (element) element.focus({ preventScroll: true });
      }
      onClose();
    }}
  />;
}
