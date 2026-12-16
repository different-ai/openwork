import { useCallback, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"

import { createClientV2 } from "@/app/lib/opencode-v2-adapter"
import { CloudFileRenderer } from "@/components/chat/message-list"
import { TooltipProvider } from "@/components/ui/tooltip"
import { cloudEngineFetchFor } from "@/react-app/kernel/cloud-engine"
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration"
import { usePlatform } from "@/react-app/kernel/platform"
import { ArtifactPanel } from "../artifacts/artifact-panel"
import type { OpenTarget } from "../artifacts/open-target"
import { ConfirmCloudFiles } from "../chat/cloud-workspace-files"
import { SessionHeaderComputerContent } from "../surface/composer/session-computer-header"
import { sessionHistoryRuntimeOwner, useSessionHistoryRuntimeOwners } from "../surface/session-history"
import { SessionSurface } from "../surface/session-surface"
import { ReactSessionRuntime } from "../sync/runtime-sync"
import { useSessionInteractions } from "../sync/use-session-interactions"
import { CloudChatApprovalMenu } from "./cloud-chat-approval-menu"
import { CloudChatComputerPicker } from "./cloud-chat-computer-picker"
import { CloudFileChip } from "./cloud-file-chip"
import { cloudFileService, type CloudFileSource } from "./cloud-file-service"
import { useRemoteHelperScope } from "./use-remote-helper-scope"
import { useCloudSurfaceProps } from "./use-cloud-surface-props"

type CloudEngine = NonNullable<ReturnType<typeof useCloudEngine>>
type CloudNativeSurfaceProps = Pick<Parameters<typeof useCloudSurfaceProps>[0], "entry" | "navigation" | "onOpenChat"> & {
  scope: string | null
  onSessionUpdated?: Parameters<typeof ReactSessionRuntime>[0]["onSessionUpdated"]
}

export function useCloudNativeAvailability(entry: CloudNativeSurfaceProps["entry"], scope: string | null): "checking" | "native" | "viewer" {
  const engine = useCloudEngine()
  const verifiedScope = useRemoteHelperScope()
  const eligible = Boolean(engine && scope && scope === verifiedScope && entry.organizationId === engine.orgId
    && entry.start.cloudChat && entry.start.target === "cloud" && entry.start.sessionId)
  const baseUrl = engine?.baseUrl ?? null
  const probe = useQuery({
    queryKey: ["cloud-engine-available", baseUrl, engine?.orgId ?? null],
    enabled: eligible,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const send = baseUrl ? cloudEngineFetchFor(baseUrl) : null
      if (!send || !baseUrl) return false
      const response = await send(`${baseUrl}/api/agent`, { signal })
      await response.body?.cancel()
      return response.ok
    },
  })
  if (!eligible) return "viewer"
  if (probe.isPending) return "checking"
  return probe.data === true ? "native" : "viewer"
}

export function CloudNativeSurface(props: CloudNativeSurfaceProps) {
  const engine = useCloudEngine()
  const verifiedScope = useRemoteHelperScope()
  const { entry, scope } = props
  const sessionId = entry.start.sessionId
  if (!engine || !scope || scope !== verifiedScope || entry.organizationId !== engine.orgId
    || !entry.start.cloudChat || entry.start.target !== "cloud" || !sessionId) return null
  return <ConnectedCloudSurface key={JSON.stringify([scope, engine.baseUrl, sessionId])} {...props} engine={engine} scope={scope} sessionId={sessionId} />
}

function ConnectedCloudSurface({ engine, sessionId, ...props }: CloudNativeSurfaceProps & { engine: CloudEngine; scope: string; sessionId: string }) {
  const { baseUrl, token, scope: workspaceId } = engine
  const client = useMemo(() => createClientV2(baseUrl, undefined, { token }), [baseUrl, token])
  const interactions = useSessionInteractions({ client, workspaceId, sessionId, workspaceRoot: "" })
  const historyOwner = sessionHistoryRuntimeOwner({ draftScope: props.scope, opencodeBaseUrl: baseUrl, runtimeWorkspaceId: workspaceId })
  useSessionHistoryRuntimeOwners(useMemo(() => [{ owner: historyOwner, authToken: token }], [historyOwner, token]))
  const { surface, selection, busy, unavailable, fileReview, finishReview, folderDialog, mount } = useCloudSurfaceProps({ ...props, workspaceId, baseUrl, sessionId, client })
  const platform = usePlatform()
  const [openFile, setOpenFile] = useState<OpenTarget | null>(null)
  const openTarget = useCallback((target: OpenTarget) => {
    if (target.kind === "url") platform.openLink(target.value)
    else if (target.kind === "file") setOpenFile(target)
  }, [platform])
  return (
    <div className="flex h-full min-h-0 min-w-0">
    <div ref={mount} className={openFile ? "hidden h-full min-h-0 min-w-0 flex-1 flex-col md:flex" : "flex h-full min-h-0 min-w-0 flex-1 flex-col"} data-cloud-native-surface={sessionId}>
      <CloudFileRenderer.Provider value={CloudFileChip}>
        <SessionHeaderComputerContent>
          <CloudChatComputerPicker selection={selection} busy={busy} unreachable={unavailable} />
        </SessionHeaderComputerContent>
        {fileReview ? <ConfirmCloudFiles paths={fileReview.paths} close={() => finishReview(false)} send={() => finishReview(true)} /> : null}
        {folderDialog}
        <ReactSessionRuntime workspaceId={workspaceId} sessionId={sessionId} opencodeBaseUrl={baseUrl} openworkToken={token} onSessionUpdated={props.onSessionUpdated} />
        <SessionSurface client={null} permissionScope="once" cloudRunModeControl={<CloudChatApprovalMenu selection={selection} />} workspaceId={workspaceId} workspaceRoot="" sessionId={sessionId}
          opencodeBaseUrl={baseUrl} openworkToken={token} {...surface} {...interactions} onOpenTarget={openTarget} />
      </CloudFileRenderer.Provider>
    </div>
    {openFile ? (
      <CloudFilePanel files={selection} target={openFile} workspaceId={workspaceId} sessionId={sessionId} onClose={() => setOpenFile(null)} />
    ) : null}
    </div>
  )
}

export function CloudFilePanel({ files, target, workspaceId, sessionId, onClose }: {
  files: CloudFileSource
  target: OpenTarget
  workspaceId: string
  sessionId: string
  onClose: () => void
}) {
  const preview = target.preview === "external" ? "code" : target.preview
  return (
    <section aria-label={`Preview of ${target.name}`} data-cloud-file-pane={target.value} className="h-full min-h-0 w-full min-w-0 border-border md:w-1/2 md:max-w-[760px] md:border-s">
      <TooltipProvider>
        <ArtifactPanel key={target.id} readOnly runPages client={cloudFileService(files)} workspaceId={workspaceId} workspaceRoot="" sessionId={sessionId}
          tab={{ id: target.id, type: "artifact", label: target.name, preview, target: { ...target, preview } }} onClose={onClose} />
      </TooltipProvider>
    </section>
  )
}
