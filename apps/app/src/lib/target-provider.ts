import * as React from "react";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { AttachmentFileActionController, FileActionTarget } from "@/components/ui/file-actions/types";

import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";

export const OfficeVisualReviewEnabled = React.createContext(false);
export const useOfficeVisualReview = () => React.useContext(OfficeVisualReviewEnabled);
export type FileListPresenter = (root: HTMLElement, loadImage: (path: string) => Promise<string | null>) => () => void;
export const FileListPresentation = React.createContext<FileListPresenter | null>(null);
export const useFileListPresenter = () => React.useContext(FileListPresentation);

export type OpenTargetOptions = {
  external?: boolean;
  reveal?: boolean;
  appPath?: string;
  appName?: string;
  nativePath?: string;
  intent?: "preview";
  sessionTargets?: OpenTarget[];
};

type OpenTargetHandler = (target: OpenTarget, options?: OpenTargetOptions) => void;

export type OpenTargetFileActionController = AttachmentFileActionController & {
  normalizeTarget: (target: OpenTarget, reference?: string) => FileActionTarget;
  normalizeWorkspaceTreeEntry: (entry: { path: string }) => FileActionTarget;
};

export type OpenTargetFileActions = {
  unifiedFileActionsEnabled?: boolean;
  fileActionController?: OpenTargetFileActionController;
};

type OpenTargetContextValue = OpenTargetFileActions & {
  client?: OpenworkServerClient;
  workspaceId?: string;
  workspaceRoot?: string;
  sessionId?: string;
  isLocalWorkspace?: boolean;
  openTargets: OpenTarget[];
  sessionFileEvidence?: OpenTarget[];
  onOpenTarget: OpenTargetHandler | undefined;
};

type OpenTargetProviderProps = OpenTargetFileActions & {
  children: React.ReactNode;
  client?: OpenworkServerClient;
  workspaceId?: string;
  workspaceRoot?: string;
  sessionId?: string;
  isLocalWorkspace?: boolean;
  openTargets?: OpenTarget[] | undefined;
  sessionFileEvidence?: OpenTarget[];
  onOpenTarget?: OpenTargetHandler | undefined;
};

const EMPTY_OPEN_TARGETS: OpenTarget[] = [];

const OpenTargetContext = React.createContext<OpenTargetContextValue>({
  openTargets: EMPTY_OPEN_TARGETS,
  onOpenTarget: undefined,
});

export function OpenTargetProvider({
  children,
  client,
  workspaceId,
  workspaceRoot,
  sessionId,
  isLocalWorkspace = false,
  openTargets = EMPTY_OPEN_TARGETS,
  sessionFileEvidence,
  onOpenTarget,
  unifiedFileActionsEnabled,
  fileActionController,
}: OpenTargetProviderProps) {
  const value = React.useMemo(
    () => ({
      client,
      workspaceId,
      workspaceRoot,
      sessionId,
      isLocalWorkspace,
      openTargets,
      sessionFileEvidence,
      onOpenTarget,
      unifiedFileActionsEnabled,
      fileActionController,
    }),
    [client, workspaceId, workspaceRoot, sessionId, isLocalWorkspace, openTargets, sessionFileEvidence, onOpenTarget, unifiedFileActionsEnabled, fileActionController],
  );

  return React.createElement(OpenTargetContext.Provider, { value }, children);
}

export function useOpenTargets() {
  return React.useContext(OpenTargetContext);
}
