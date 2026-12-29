import { ChevronRight } from "lucide-react"
import type { ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { t } from "@/i18n"

export type AutomationRunStackProps = {
  latest: ReactNode
  earlier: readonly { key: string; node: ReactNode }[]
}

export function AutomationRunStack({ latest, earlier }: AutomationRunStackProps) {
  const count = earlier.length
  return (
    <div data-automation-run-stack>
      {latest}
      {count > 0 && (
        <Collapsible className="mt-1">
          <CollapsibleTrigger
            render={<Button variant="ghost" size="sm" className="group/earlier-runs gap-1 px-1 text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none" />}
          >
            <ChevronRight aria-hidden="true" className="size-4 stroke-[1.5] group-aria-expanded/earlier-runs:rotate-90 motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out" />
            {t(count === 1 ? "automation_card.earlier_one" : "automation_card.earlier_other", { count })}
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1 space-y-2">
            {earlier.map(({ key, node }) => <div key={key}>{node}</div>)}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}
