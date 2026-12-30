import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { PublicPart } from "@openwork/ui/modules"
import { Check, Copy } from "lucide-react"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { MarkdownBlock, type RenderedMarkdownListener } from "@/components/markdown/markdown"
import { cn } from "@/lib/utils"

const messageContentClassName =
  "rounded-lg p-2 text-foreground leading-relaxed bg-secondary prose wrap-break-word whitespace-normal"

export type MessageProps = {
  children: React.ReactNode
  className?: string
} & React.HTMLProps<HTMLDivElement>

const Message = ({ children, className, ...props }: MessageProps) => (
  <div className={cn("flex gap-3", className)} {...props}>
    {children}
  </div>
)

export type MessageAvatarProps = {
  src: string
  alt: string
  fallback?: string
  delayMs?: number
  className?: string
}

const MessageAvatar = ({
  src,
  alt,
  fallback,
  delayMs,
  className,
}: MessageAvatarProps) => {
  return (
    <Avatar className={cn("h-8 w-8 shrink-0", className)}>
      <AvatarImage src={src} alt={alt} />
      {fallback && (
        <AvatarFallback delay={delayMs}>{fallback}</AvatarFallback>
      )}
    </Avatar>
  )
}

export type MessageContentProps = {
  children: React.ReactNode
  markdown?: boolean
  isStreaming?: boolean
  finalAssistantReply?: boolean
  sessionReferences?: boolean
  highlightQuery?: string
  githubReferences?: boolean
  onRunCommand?: (command: string) => void
  onRenderedMarkdown?: RenderedMarkdownListener
  className?: string
} & React.ComponentProps<"div">

const MessageContent = ({
  children,
  markdown = false,
  className,
  isStreaming,
  finalAssistantReply,
  sessionReferences,
  highlightQuery,
  githubReferences,
  onRunCommand,
  onRenderedMarkdown,
  ...props
}: MessageContentProps) => {
  if (markdown) {
    return (
      <MarkdownBlock
        className={cn(messageContentClassName, className)}
        text={children as string}
        streaming={isStreaming}
        finalAssistantReply={finalAssistantReply}
        sessionReferences={sessionReferences}
        highlightQuery={highlightQuery}
        githubReferences={githubReferences}
        onRunCommand={onRunCommand}
        onRenderedMarkdown={onRenderedMarkdown}
        {...props}
      />
    )
  }

  return (
    <div
      className={cn(messageContentClassName, className)}
      {...props}
    >
      {children}
    </div>
  )
}

export type MessageActionsProps = {
  children: React.ReactNode
  className?: string
} & React.HTMLProps<HTMLDivElement>

const MessageActions = ({
  children,
  className,
  ...props
}: MessageActionsProps) => (
  <div
    className={cn("text-muted-foreground flex items-center gap-2", className)}
    {...props}
  >
    {children}
  </div>
)

export type MessageActionProps = {
  className?: string
  tooltip: React.ReactNode
  children: React.ReactElement
  side?: "top" | "bottom" | "left" | "right"
} & React.ComponentProps<typeof Tooltip>

const MessageAction = ({
  tooltip,
  children,
  className,
  side = "top",
  ...props
}: MessageActionProps) => {
  return (
    <Tooltip {...props}>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} className={className}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

export function MessageCopyControl({ copied, onCopy }: { copied: boolean; onCopy: () => void }) {
  return (
    <PublicPart path="chat.message.actions.copy" value={{ label: "Copy message", title: "Copy", Icon: Copy, copied }}>
      {({ label, title, Icon }) => (
        <MessageAction tooltip={copied ? "Copied!" : title}>
          <Button variant="ghost" size="icon" aria-label={label} onClick={() => void onCopy()}>
            {copied ? <Check /> : <Icon />}
          </Button>
        </MessageAction>
      )}
    </PublicPart>
  )
}

export { Message, MessageAvatar, MessageContent, MessageActions, MessageAction }
