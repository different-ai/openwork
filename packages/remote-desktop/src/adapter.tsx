"use client";

import { createContext, useContext, type ReactNode } from "react";
import { z } from "zod";

export type RemoteDesktopView = "browser" | "computer";
export type RemoteDesktopAction = "continue" | "pause" | "resume" | "rebuild";

export type RemoteDesktopTask = {
  id: string;
  title: string;
  status: "working" | "completed" | "failed";
  reason?: string;
};

export const remoteDesktopViewerSchema = z.union([
  z.object({ state: z.literal("paused") }),
  z.object({
    state: z.literal("connected"),
    url: z.string().url(),
    expiresAt: z.number(),
    paused: z.boolean(),
    workspaceNotice: z.string().optional(),
    checkpointAt: z.iso.datetime({ offset: true }).optional(),
  }),
]);
export type RemoteDesktopViewerResponse = z.infer<typeof remoteDesktopViewerSchema>;

export type RemoteDesktopViewerResult =
  | { ok: true; data: RemoteDesktopViewerResponse }
  | { ok: false; status: number; error?: string; message?: string };

export type RemoteDesktopActionResult =
  | { ok: true }
  | { ok: false; error?: string; message?: string };

/** Host-provided transport and scoping hooks for the shared cloud browser and computer viewer. */
export type RemoteDesktopHostAdapter = {
  scopeKey: string;
  organizationId: string;
  principalId: string;
  chatKey: string | null;
  views: readonly RemoteDesktopView[];
  assistantName?: string;
  requestViewer: (input: {
    view: RemoteDesktopView;
    control: boolean;
    wake?: boolean;
    takeover?: boolean;
    signal?: AbortSignal;
  }) => Promise<RemoteDesktopViewerResult>;
  performAction: (action: RemoteDesktopAction) => Promise<RemoteDesktopActionResult>;
  stopTask?: () => Promise<void>;
  dialogClassName?: string;
  workbotCompat?: boolean;
};

const RemoteDesktopHostContext = createContext<RemoteDesktopHostAdapter | null>(null);

/** Supplies the remote-desktop host adapter to RemoteDesktopScreen, LiveGlimpse, LastGlimpse, and RemoteBrowserCard. */
export function RemoteDesktopHostProvider({
  adapter,
  children,
}: {
  adapter: RemoteDesktopHostAdapter;
  children: ReactNode;
}) {
  return <RemoteDesktopHostContext.Provider value={adapter}>{children}</RemoteDesktopHostContext.Provider>;
}

/** Reads the active remote-desktop host adapter; throws when used outside RemoteDesktopHostProvider. */
export function useRemoteDesktopHost(): RemoteDesktopHostAdapter {
  const host = useContext(RemoteDesktopHostContext);
  if (!host) throw new Error("RemoteDesktopHostProvider is required to render remote desktop views.");
  return host;
}

/** Reads the active remote-desktop host adapter, or null when no provider is mounted. */
export function useOptionalRemoteDesktopHost(): RemoteDesktopHostAdapter | null {
  return useContext(RemoteDesktopHostContext);
}
