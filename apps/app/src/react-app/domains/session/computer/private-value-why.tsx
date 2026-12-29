import type { ReactNode } from "react"
import { Lock } from "lucide-react"
import type { PrivateValueDecision } from "@openwork/types/desktop-ipc"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { t } from "@/i18n"

const HIDDEN_CHARACTERS = /[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u115F-\u1160\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu

const PRIVATE_VALUE_HIDDEN = new RegExp(`${HIDDEN_CHARACTERS.source}|[\\t\\r\\n]`, "gu")
const characterCode = (character: string) => `<U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`
export const visiblePrivateValueText = (text: string) => text.replace(PRIVATE_VALUE_HIDDEN, characterCode)

export function revealHidden(text: string, showLineBreaks = true): { parts: ReactNode[]; hidden: number } {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(showLineBreaks ? PRIVATE_VALUE_HIDDEN : HIDDEN_CHARACTERS)) {
    const at = match.index ?? 0
    parts.push(text.slice(last, at))
    parts.push(<mark key={at} className="rounded bg-amber-3 px-0.5 text-amber-11">{characterCode(match[0])}</mark>)
    last = at + match[0].length
  }
  parts.push(text.slice(last))
  return { parts, hidden: (parts.length - 1) / 2 }
}

export function PrivateValueWhy({ trace, changedBy }: Pick<PrivateValueDecision, "trace" | "changedBy">) {
  return <Popover>
    <PopoverTrigger render={<Button variant="ghost" size="xs" className="font-normal text-dls-secondary" />} data-testid="session-computer-credential-why">{t("session.why_am_i_asked")}</PopoverTrigger>
    <PopoverContent align="end" aria-label={t("session.why_am_i_asked")} className="w-80 gap-2.5">
      <ol className="space-y-2.5">
        {trace.map((step, index) => <li key={`${step.layer}-${index}`} data-decisive={step.decisive} className="border-l-2 border-dls-border pl-2.5 text-xs leading-4.5 text-dls-secondary data-[decisive=true]:border-dls-text">
          <div className="flex items-center gap-1.5 font-medium text-dls-text">{revealHidden(step.name).parts}{step.locked && <Lock className="size-3" aria-label={t("common.locked")} />}{step.decisive && <span className="ml-auto text-xs text-dls-secondary">{t("session.deciding_rule")}</span>}</div>
          {revealHidden(step.text).parts}
        </li>)}
      </ol>
      <p className="border-t border-dls-border pt-2 text-xs text-dls-secondary">{revealHidden(changedBy).parts}</p>
    </PopoverContent>
  </Popover>
}
