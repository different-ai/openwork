import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"

import { createClientV2 } from "@/app/lib/opencode-v2-adapter"
import { CloudFileRenderer } from "@/components/chat/message-list"
import { cloudEngineFetchFor } from "@/react-app/kernel/cloud-engine"
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration"
import { ConfirmCloudFiles } from "../chat/cloud-workspace-files"
import { SessionHeaderComputerContent } from "../surface/composer/session-computer-header"
import { sessionHistoryRuntimeOwner, useSessionHistoryRuntimeOwners } from "../surface/session-history"
import { SessionSurface } from "../surface/session-surface"
import { ReactSessionRuntime } from "../sync/runtime-sync"
import { useSessionInteractions } from "../sync/use-session-interactions"
import { CloudChatApprovalMenu } from "./cloud-chat-approval-menu"
import { CloudChatComputerPicker } from "./cloud-chat-computer-picker"
import { CloudFileChip } from "./cloud-file-chip"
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
  const { surface, selection, busy, unavailable, fileReview, finishReview, mount } = useCloudSurfaceProps({ ...props, workspaceId, baseUrl, sessionId, client })
  return (
    <div ref={mount} className="flex h-full min-h-0 min-w-0 flex-col" data-cloud-native-surface={sessionId}>
      <CloudFileRenderer.Provider value={CloudFileChip}>
        <SessionHeaderComputerContent>
          <CloudChatComputerPicker selection={selection} busy={busy} unreachable={unavailable} />
        </SessionHeaderComputerContent>
        {fileReview ? <ConfirmCloudFiles paths={fileReview.paths} close={() => finishReview(false)} send={() => finishReview(true)} /> : null}
        <ReactSessionRuntime workspaceId={workspaceId} sessionId={sessionId} opencodeBaseUrl={baseUrl} openworkToken={token} onSessionUpdated={props.onSessionUpdated} />
        <SessionSurface client={null} permissionScope="once" cloudRunModeControl={<CloudChatApprovalMenu selection={selection} />} workspaceId={workspaceId} workspaceRoot="" sessionId={sessionId}
          opencodeBaseUrl={baseUrl} openworkToken={token} {...surface} {...interactions} />
      </CloudFileRenderer.Provider>
    </div>
  )
}
