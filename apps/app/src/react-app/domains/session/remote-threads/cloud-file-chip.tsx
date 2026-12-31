import { createContext, use, useCallback, useRef, useState } from "react"
import { MonitorUp, Download, Expand, LoaderCircle, Lock } from "lucide-react"
import type { FileUIPart } from "ai"
import { isWebChatComputer, CLOUD_CHAT_MAX_FILES, cloudChatSessionIdSchema, cloudRunSchema } from "@openwork/types/den/remote-sessions"

import { QueryClientContext } from "@tanstack/react-query"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import type { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { createDenClient, DenApiError, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/sonner"
import { DenAuthContext, getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { AttachmentFileChip } from "@/components/chat/composer-pill"
import { ImageLightbox } from "@/components/chat/image-lightbox"

export type CloudCopyTarget = { sessionId: string; org: string; revision: string; label: string }
export const CloudCopyDestination = createContext<CloudCopyTarget | null>(null)

export function cloudCopyTarget({ target, binding, expectedBindingRevision, workspaceRevision }: ReturnType<typeof useCloudChatComputerSelection>): CloudCopyTarget | null {
  const current = binding.data
  if (!target || !expectedBindingRevision || workspaceRevision !== expectedBindingRevision || current?.revision !== expectedBindingRevision ||
    !isWebChatComputer(current.computerId) || current.folder !== "/shared") return null
  return { sessionId: target.sessionId, org: target.org, revision: expectedBindingRevision, label: current.label || "selected computer" }
}

export const CLOUD_FILE_PREFIX = "openwork-cloud-file:"

function cloudFileReference(url: string) {
  if (!url.startsWith(CLOUD_FILE_PREFIX)) return null
  const [sessionId, messageId, index, ...rest] = url.slice(CLOUD_FILE_PREFIX.length).split("/")
  if (rest.length || !index || !/^(0|[1-9][0-9]*)$/.test(index)) return null
  const session = cloudChatSessionIdSchema.safeParse(sessionId)
  const message = cloudRunSchema.shape.messageId.safeParse(messageId)
  const fileIndex = Number(index)
  if (!session.success || !message.success || fileIndex >= CLOUD_CHAT_MAX_FILES) return null
  return { sessionId: session.data, messageId: message.data, index: fileIndex }
}

function saveAttachment(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.hidden = true
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }
}

export function CloudFileChip({ part }: { part: FileUIPart }) {
  const auth = use(DenAuthContext)
  const identity = auth?.isSignedIn ? auth.verifiedIdentity : null
  const settings = readDenSettings()
  const selected = use(CloudCopyDestination)
  const destination = selected && selected.org === identity?.organizationId && selected.sessionId === cloudFileReference(part.url)?.sessionId
    ? selected : null
  const key = JSON.stringify([identity?.principalId, identity?.organizationId, settings.baseUrl, settings.apiBaseUrl, settings.activeOrgId, part.url, destination?.revision])
  return <ScopedCloudFileChip key={key} part={part} identity={identity} settings={settings} destination={destination} />
}

function ScopedCloudFileChip({ part, identity, settings, destination }: {
  destination: CloudCopyTarget | null
  part: FileUIPart
  identity: ReturnType<typeof getVerifiedDenIdentity>
  settings: ReturnType<typeof readDenSettings>
}) {
  const reference = cloudFileReference(part.url)
  const filename = part.filename || "Attached file"
  const basename = filename.slice(filename.lastIndexOf("/") + 1)
  const token = settings.authToken?.trim()
  const unavailable = !reference ? "Attachment unavailable"
    : !identity || !token ? "Sign in to download"
    : identity.organizationId !== settings.activeOrgId?.trim() ? "Switch to the original organization to download" : null
  const request = useRef<AbortController | null>(null)
  const queries = use(QueryClientContext)
  const [copied, setCopied] = useState<string | null>(null)
  const [pending, setPending] = useState<"download" | "preview" | "copy" | null>(null)

  const image = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(part.mediaType)
  const [preview, setPreview] = useState<{ src: string; reference: string; isCurrent: () => boolean } | null>(null)
  const attachChip = useCallback((node: HTMLSpanElement | null) => {
    if (!node) return
    return () => request.current?.abort()
  }, [])
  const watchPreview = useCallback((node: HTMLSpanElement | null) => {
    if (!node || !preview) return
    return subscribeVerifiedDenIdentity(() => {
      if (!preview.isCurrent()) setPreview(null)
    })
  }, [preview])

  async function loadFile(button: HTMLButtonElement, action: "download" | "preview" | "copy") {
    if (unavailable || !identity || !reference || !token || request.current) return
    const isCurrent = () => {
      const current = getVerifiedDenIdentity()
      return current?.principalId === identity.principalId && current.organizationId === identity.organizationId
        && isDenSessionSnapshotCurrent(settings)
    }
    if (!isCurrent()) return

    const controller = new AbortController()
    request.current = controller
    const unsubscribe = subscribeVerifiedDenIdentity(() => {
      if (!isCurrent()) controller.abort()
    })
    setPending(action)
    const canUseBytes = () => button.isConnected && !controller.signal.aborted && isCurrent()
    try {
      const client = createDenClient({ ...settings, token })
      if (action === "copy") {
        if (!destination) return
        const result = await client.cloudWorkspaceFile(destination.org, reference.sessionId, {
          action: "copy", messageId: reference.messageId, index: reference.index, revision: destination.revision,
        }, controller.signal)
        if (result.action !== "copy") throw new Error("Missing copy receipt")
        if (!canUseBytes()) return
        setCopied(result.path)
        void queries?.invalidateQueries({ predicate: query => query.queryKey[0] === "workspace-file-tree" && query.queryKey[2] === destination.revision })
        return
      }
      const blob = await client.downloadCloudChatFile(identity.organizationId, reference.sessionId, reference.messageId, reference.index, controller.signal)
      if (!canUseBytes()) return
      if (action === "download") return saveAttachment(blob, basename)
      const src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject()
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob.slice(0, blob.size, part.mediaType))
      })
      if (canUseBytes()) setPreview({ src, reference: part.url, isCurrent })
    } catch (error) {
      if (action === "copy") {
        if (canUseBytes()) toast.error(error instanceof DenApiError && error.code === "workspace_file_refused" ? error.message
          : "Couldn’t confirm the copy. Check the computer inbox before trying again.")
        return
      }
      if (canUseBytes()) toast.error(action === "download" ? "Couldn’t download this file. Try again." : "Couldn’t preview this image. Try again.")
    } finally {
      unsubscribe()
      request.current = null
      if (button.isConnected) setPending(null)
    }
  }

  const downloadLabel = pending === "download" ? `Downloading ${filename}` : `Download ${filename}`
  const previewLabel = pending === "preview" ? `Loading preview of ${filename}` : `Preview ${filename}`
  const DownloadIcon = unavailable ? Lock : pending === "download" ? LoaderCircle : Download
  const PreviewIcon = pending === "preview" ? LoaderCircle : Expand
  return (
    <span ref={attachChip} className="inline-flex min-w-0 max-w-full flex-col">
      <span ref={watchPreview} className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          className="h-auto min-w-0 max-w-full shrink rounded-xl p-0 enabled:hover:opacity-80"
          data-cloud-file-chip
          disabled={Boolean(unavailable || pending)}
          focusableWhenDisabled={Boolean(!unavailable && pending)}
          aria-busy={pending === "download" || undefined}
          aria-label={unavailable ? `${filename}: ${unavailable}` : downloadLabel}
          title={unavailable ?? downloadLabel}
          onClick={(event) => void loadFile(event.currentTarget, "download")}
        >
          <AttachmentFileChip
            filename={basename}
            path={basename === filename ? undefined : filename}
            mime={part.mediaType}
            className="max-w-[min(15rem,100%)] pr-2.5 pointer-coarse:h-11"
            actions={<DownloadIcon aria-hidden="true" className={`size-4 text-muted-foreground ${pending === "download" ? "motion-safe:animate-spin" : ""}`} />}
          />
        </Button>
        {destination && !unavailable ? (
          <PublicPart path="session.panel.files.copyAttachment" value={{
            label: pending === "copy" ? "Copying…" : "Copy to computer", Icon: pending === "copy" ? LoaderCircle : MonitorUp,
          }}>
            {({ label, Icon }) => <Button type="button" size="icon" variant="ghost" className="rounded-xl text-muted-foreground pointer-coarse:size-11"
              disabled={Boolean(pending)} aria-busy={pending === "copy" || undefined}
              aria-label={`${label} (${destination.label}) — ${basename}`} title={`${label} (${destination.label})`}
              onClick={event => void loadFile(event.currentTarget, "copy")}>
              <Icon aria-hidden="true" className={pending === "copy" ? "motion-safe:animate-spin" : undefined} />
            </Button>}
          </PublicPart>
        ) : null}
        {image && !unavailable ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="rounded-xl text-muted-foreground pointer-coarse:size-11"
            disabled={Boolean(pending)}
            focusableWhenDisabled
            aria-busy={pending === "preview" || undefined}
            aria-label={previewLabel}
            title={previewLabel}
            onClick={(event) => void loadFile(event.currentTarget, "preview")}
          >
            <PreviewIcon aria-hidden="true" className={pending === "preview" ? "motion-safe:animate-spin" : undefined} />
          </Button>
        ) : null}
      </span>
      {copied && destination && !unavailable ? <span role="status" className="mt-1 break-all text-xs text-muted-foreground">
        Copied to {destination.label} <code className="select-all">{copied}</code>
      </span> : null}
      {unavailable ? <span className="mt-1 text-xs text-muted-foreground">{unavailable}</span> : null}
      {preview && !unavailable && preview.reference === part.url && preview.isCurrent() ? (
        <ImageLightbox src={preview.src} alt={filename} open onOpenChange={open => { if (!open) setPreview(null) }} />
      ) : null}
    </span>
  )
}
