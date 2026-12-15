import { use, useRef, useState, type MouseEvent } from "react"
import type { FileUIPart } from "ai"
import { CLOUD_CHAT_MAX_FILES, cloudChatSessionIdSchema, cloudRunSchema } from "@openwork/types/den/remote-sessions"

import { createDenClient, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/sonner"
import { DenAuthContext, getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { AttachmentFileChip } from "@/components/chat/composer-pill"
import { ImageLightbox } from "@/components/chat/image-lightbox"
import { Expand } from "lucide-react"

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
    URL.revokeObjectURL(url)
  }
}

export function CloudFileChip({ part }: { part: FileUIPart }) {
  const auth = use(DenAuthContext)
  const identity = auth?.isSignedIn ? auth.verifiedIdentity : null
  const reference = cloudFileReference(part.url)
  const filename = part.filename || "Attached file"
  const settings = readDenSettings()
  const canDownload = Boolean(reference && identity && settings.authToken?.trim()
    && identity.organizationId === settings.activeOrgId?.trim())
  const request = useRef<AbortController | null>(null)
  const [downloading, setDownloading] = useState(false)

  const image = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(part.mediaType)
  const [preview, setPreview] = useState<string | null>(null)

  async function download(event: MouseEvent<HTMLButtonElement>, expand = false) {
    const button = event.currentTarget
    if (!canDownload || !identity || !reference || request.current) return
    const token = settings.authToken?.trim()
    if (!token) return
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
    setDownloading(true)
    try {
      const client = createDenClient({ ...settings, token })
      const blob = await client.downloadCloudChatFile(identity.organizationId, reference.sessionId, reference.messageId, reference.index, controller.signal)
      if (!button.isConnected || controller.signal.aborted || !isCurrent()) return
      if (!expand || !image) return saveAttachment(blob, filename)
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject()
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob.slice(0, blob.size, part.mediaType))
      })
      if (button.isConnected && !controller.signal.aborted && isCurrent()) setPreview(url)
    } catch {
      if (button.isConnected && !controller.signal.aborted && isCurrent()) toast.error("Couldn’t download this file. Try again.")
    } finally {
      unsubscribe()
      request.current = null
      if (button.isConnected) setDownloading(false)
    }
  }

  const label = `Download ${filename}`
  const chip = (
    <Button
      type="button"
      variant="ghost"
      className="h-auto min-w-0 max-w-full rounded-xl p-0 enabled:hover:opacity-80"
      data-cloud-file-chip
      disabled={!canDownload || downloading}
      aria-busy={downloading || undefined}
      aria-label={label}
      title={!reference ? "Attachment unavailable" : !canDownload ? "Sign in to download this file" : label}
      onClick={(event) => void download(event)}
    >
      <AttachmentFileChip filename={filename} mime={part.mediaType} />
    </Button>
  )
  if (!image || !canDownload) return chip
  return <span className="inline-flex min-w-0 items-center gap-1">
    {chip}
    <Button type="button" variant="ghost" size="icon-xs" disabled={downloading} aria-label={`Expand ${filename}`} onClick={event => void download(event, true)}>
      <Expand aria-hidden="true" />
    </Button>
    {preview ? <ImageLightbox src={preview} alt={filename} open onOpenChange={open => { if (!open) setPreview(null) }} /> : null}
  </span>
}
