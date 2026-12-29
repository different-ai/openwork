"use client"

import * as React from "react"
import { BookOpenCheck } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  createdSkillAccessLabel,
  createdSkillLibraryDetailId,
  type CreatedSkillCard as CreatedSkillCardModel,
  type CreatedSkillsModel,
} from "@/lib/created-skill"
import { t } from "@/i18n"

export type CreatedSkillsContextValue = CreatedSkillsModel & {
  onOpenSkill?: (detailId: string) => void
  onCheckSharing?: (pluginId: string) => Promise<void>
}

export type ReadyCreatedSkill = Extract<CreatedSkillCardModel, { kind: "ready" }>

export type CreatedSkillSharing = {
  enabled: boolean
  ownedPluginIds: ReadonlySet<string>
  onShareSkill: (card: ReadyCreatedSkill, onSaved: () => Promise<void>) => void
}

export const CreatedSkillSharingContext = React.createContext<CreatedSkillSharing | null>(null)

const EMPTY: CreatedSkillsContextValue = { cards: [], shareLabels: new Map(), savedNames: new Map() }

export const CreatedSkillsContext = React.createContext<CreatedSkillsContextValue>(EMPTY)

export function useCreatedSkills() {
  return React.useContext(CreatedSkillsContext)
}

function KindTile() {
  return (
    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-slate-4 text-muted-foreground">
      <BookOpenCheck className="size-4.5" strokeWidth={1.5} />
    </span>
  )
}

const OPEN_CLASS = "h-7 rounded-lg bg-background px-3 text-xs before:rounded-[inherit]"

export function CreatedSkillCard({ card }: { card: CreatedSkillCardModel }) {
  const { onOpenSkill, onCheckSharing } = useCreatedSkills()
  const sharing = React.useContext(CreatedSkillSharingContext)
  const [checking, setChecking] = React.useState(false)

  if (card.kind === "loading") {
    return (
      <div data-created-skill="loading" aria-busy="true" className="flex min-h-17 w-full max-w-110 items-center gap-3 rounded-xl bg-sidebar p-3">
        <KindTile />
        <div className="flex min-w-0 flex-1 flex-col gap-2" aria-hidden="true">
          <Skeleton className="h-3 w-28 rounded-sm bg-slate-4" />
          <Skeleton className="h-2 w-44 rounded-sm bg-slate-4" />
        </div>
        <span className="sr-only">{t("chat.loading_the_saved_skill")}</span>
        <Button type="button" variant="outline" size="sm" className={OPEN_CLASS} disabled>{t("den.open")}</Button>
      </div>
    )
  }

  const label = createdSkillAccessLabel(card)
  const unverified = card.pending?.state === "unverified"
  return (
    <div className="flex flex-col items-start gap-1">
      <div
        data-created-skill={card.skillId}
        className="flex min-h-17 w-full max-w-110 items-center gap-3 rounded-xl bg-sidebar p-3"
      >
        <KindTile />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{card.name}</p>
          <p data-created-skill-access="" className="truncate pt-0.5 text-xs text-muted-foreground">{label}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onOpenSkill && onCheckSharing && sharing?.enabled && sharing.ownedPluginIds.has(card.pluginId) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={OPEN_CLASS}
              aria-label={t("common.share", { name: card.name })}
              onClick={() => sharing.onShareSkill(card, () => onCheckSharing(card.pluginId))}
            >
              {t("extensions.add_plugin_share")}
            </Button>
          ) : null}
          {onOpenSkill ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={OPEN_CLASS}
              aria-label={t("chat.open_in_library", { name: card.name })}
              onClick={() => onOpenSkill(createdSkillLibraryDetailId(card))}
            >
              {t("den.open")}
            </Button>
          ) : null}
        </div>
      </div>
      {unverified && onCheckSharing ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-6 px-0 text-xs text-foreground underline underline-offset-3"
          disabled={checking}
          aria-busy={checking || undefined}
          onClick={() => {
            setChecking(true)
            void onCheckSharing(card.pluginId).finally(() => setChecking(false))
          }}
        >
          {checking ? t("extensions.mcp_check_pending") : t("common.check_status")}
        </Button>
      ) : null}
    </div>
  )
}
