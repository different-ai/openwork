import * as React from "react"
import { Check, Copy } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  ATTACHMENT_CHIP_CLASS,
  ATTACHMENT_CHIP_ICON_CLASS,
  ATTACHMENT_CHIP_META_CLASS,
  ATTACHMENT_CHIP_NAME_CLASS,
  CHIP_ICONS,
  COMPOSER_BADGE_CLASS,
  COMPOSER_BADGE_LABEL_CLASS,
  COMPOSER_BADGE_META_CLASS,
  COMPOSER_BADGE_SLOT_CLASS,
  attachmentChipIcon,
  attachmentChipMeta,
  composerBadgeLogoClass,
  composerBadgeSlotClass,
  composerPillBadge,
  lineCount,
  pastedTextBadge,
  sessionReferenceBadge,
  shortenAttachmentPath,
  type ChipIcon,
  type ComposerBadge,
} from "@/react-app/domains/session/surface/composer/composer-chips"
import type { ComposerPill } from "@/react-app/domains/session/surface/composer/composer-pills"
import { sessionReferenceHref, type SessionReferenceIdentity } from "./session-reference"
import { useSessionReferencesMaybe } from "./session-reference-context"
import { cn } from "@/lib/utils"
import { currentLocale, t } from "@/i18n"

export function ChipIconSvg(props: { icon: ChipIcon; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={props.className}
    >
      {CHIP_ICONS[props.icon].map(([tag, attrs], index) => React.createElement(tag, { key: index, ...attrs }))}
    </svg>
  )
}

function BadgeSlot(props: { badge: ComposerBadge }) {
  const { slot } = props.badge
  const logoUrls = "logoUrls" in slot ? slot.logoUrls : []
  const [failed, setFailed] = React.useState(0)
  const logo = logoUrls[failed]
  if ("initial" in slot) {
    const className = slot.faceClassName
      ? cn(COMPOSER_BADGE_SLOT_CLASS, "rounded-full text-white", slot.faceClassName)
      : composerBadgeSlotClass(props.badge, false)
    return <span className={className}>{slot.initial}</span>
  }
  if (logo) {
    return (
      <span className={composerBadgeSlotClass(props.badge, true)}>
        <img src={logo} alt="" decoding="async" className={composerBadgeLogoClass(slot)} onError={() => setFailed((current) => current + 1)} />
      </span>
    )
  }
  return (
    <span className={composerBadgeSlotClass(props.badge, false)}>
      <ChipIconSvg icon={"icon" in slot ? slot.icon : slot.fallback} className="size-3" />
    </span>
  )
}

export function ComposerBadgeChip(props: { badge: ComposerBadge; className?: string; open?: boolean }) {
  return (
    <span className={cn(COMPOSER_BADGE_CLASS, props.className)} title={props.badge.title} data-composer-badge={props.badge.kind}>
      <BadgeSlot badge={props.badge} />
      <span className={COMPOSER_BADGE_LABEL_CLASS}>{props.badge.label}</span>
      {props.badge.meta ? <span className={COMPOSER_BADGE_META_CLASS}>{props.badge.meta}</span> : null}
      {props.badge.disclosure ? (
        <ChipIconSvg icon="chevron" className={cn("size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none", props.open && "rotate-90")} />
      ) : null}
    </span>
  )
}

export function ComposerPillChip(props: { pill: ComposerPill; className?: string }) {
  if (props.pill.kind === "session") return <SessionReferenceChip reference={props.pill} className={props.className} />
  return <ComposerBadgeChip badge={composerPillBadge(props.pill)} className={props.className} />
}

export function SessionReferenceChip(props: { reference: SessionReferenceIdentity & { title: string }; className?: string }) {
  const references = useSessionReferencesMaybe()
  const resolved = references?.resolve(sessionReferenceHref(props.reference))
  if (!references || !resolved) {
    return (
      <ComposerBadgeChip
        badge={sessionReferenceBadge(props.reference.title, { unavailable: Boolean(references) })}
        className={cn(references && "opacity-70", props.className)}
      />
    )
  }
  const badge = sessionReferenceBadge(resolved.title)
  const open = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.button === 0 || event.button === 1) references.openReference(resolved)
  }
  return (
    <a
      href={sessionReferenceHref(resolved)}
      aria-label={(resolved.archived ? t("chat.open_archived_task", { title: resolved.title }) : t("common.open_task", { title: resolved.title }))}
      title={resolved.title}
      data-session-reference=""
      className="inline-flex max-w-full rounded-lg align-middle transition-colors hover:[&>span]:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      onClick={open}
      onAuxClick={open}
      onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
    >
      <ComposerBadgeChip badge={badge} className={cn("mx-0 cursor-pointer", props.className)} />
    </a>
  )
}

const PREVIEW_LINES = 6

export function PastedTextChip(props: { text: string; renderText?: (text: string) => React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const lines = props.text.split(/\r\n|\r|\n/)
  const total = lineCount(props.text)
  const more = Math.max(0, total - PREVIEW_LINES)
  React.useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <>
      <button
        type="button"
        className="inline rounded-lg align-middle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        aria-expanded={open}
        aria-label={open ? t("chat.hide_pasted_text") : t("chat.show_pasted_text")}
        onClick={() => setOpen((current) => !current)}
      >
        <ComposerBadgeChip badge={pastedTextBadge(total)} open={open} className="mx-0" />
      </button>
      {open ? (
        <span className="my-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-left" data-pasted-text-preview>
          <span className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">
              {t("chat.lines_characters", { count: total, total: props.text.length.toLocaleString(currentLocale()) })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                void navigator.clipboard.writeText(props.text).then(() => setCopied(true))
              }}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? t("composer.computer_setup_copied") : t("config.copy")}
            </Button>
          </span>
          <span className="mt-1 block overflow-hidden whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground">
            {props.renderText ? props.renderText(lines.slice(0, PREVIEW_LINES).join("\n")) : lines.slice(0, PREVIEW_LINES).join("\n")}
          </span>
          {more > 0 ? (
            <span className="mt-1 block text-[11px] text-muted-foreground">{t("chat.more_lines", { count: more })}</span>
          ) : null}
        </span>
      ) : null}
    </>
  )
}

export function AttachmentFileChip(props: {
  filename: string
  mime: string
  bytes?: number
  onOpen?: () => void
  actions?: React.ReactNode
  className?: string
  contextActions?: Pick<React.ComponentProps<"span">, "onContextMenu" | "onKeyDown">
  path?: string
}) {
  const content = (
    <>
      <span className={ATTACHMENT_CHIP_ICON_CLASS}>
        <ChipIconSvg icon={attachmentChipIcon(props.filename, props.mime)} className="size-4" />
      </span>
      <span className="min-w-0">
        <span className={ATTACHMENT_CHIP_NAME_CLASS}>{props.path ? shortenAttachmentPath(props.path) : props.filename}</span>
        <span className={ATTACHMENT_CHIP_META_CLASS}>{attachmentChipMeta(props)}</span>
      </span>
    </>
  )
  return (
    <span className={cn(ATTACHMENT_CHIP_CLASS, props.actions ? "pr-1" : null, props.className)} title={props.path ?? props.filename} data-attachment-chip {...props.contextActions}>
      {props.onOpen ? (
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 text-left transition-opacity hover:opacity-80"
          onClick={props.onOpen}
          title={t("chat.open_in_artifacts", { filename: props.filename })}
        >
          {content}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-2">{content}</span>
      )}
      {props.actions}
    </span>
  )
}
