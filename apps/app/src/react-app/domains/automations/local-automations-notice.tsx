/** @jsxImportSource react */
import { skipToken, useQuery } from "@tanstack/react-query"
import { Clock3 } from "lucide-react"

import type { OpenworkServerClient } from "@/app/lib/openwork-server"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { t } from "@/i18n"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { createLocalAutomationsClient, LOCAL_AUTOMATIONS_OWNER, localAutomationsQueryRoot } from "./local-automations-client"

export function LocalAutomationsNotice({ server }: { server: OpenworkServerClient | null }) {
  const query = useQuery({
    queryKey: [...localAutomationsQueryRoot(server), "paused"],
    queryFn: server ? () => createLocalAutomationsClient(server).listAutomations(LOCAL_AUTOMATIONS_OWNER) : skipToken,
    retry: false,
  })
  const count = query.data?.items.filter(({ automation }) => automation.state === "active").length ?? 0
  if (count === 0) return null
  return (
    <PublicPart path="automations.local.paused" value={{ label: t("automations.local_paused", { count }), Icon: Clock3 }}>
      {({ label, Icon }) => <Alert data-local-automations-paused>
        <Icon aria-hidden="true" />
        <AlertDescription>{label}</AlertDescription>
      </Alert>}
    </PublicPart>
  )
}
