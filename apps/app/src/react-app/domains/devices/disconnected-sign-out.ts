import { readDenSettings } from "@/app/lib/den"
import { notifyAlert } from "@/react-app/shell/notifications"
import { thisComputerStillDisconnected, useComputerConnectionStore } from "./computer-connection-store"
import { t } from "@/i18n"

let explainedSignIn: string | null = null

export function explainSignOutAfterDisconnect() {
  if (!thisComputerStillDisconnected()) return
  const signIn = useComputerConnectionStore.getState().disconnectedSignIn
  if (signIn === explainedSignIn) return
  explainedSignIn = signIn
  const organization = readDenSettings().activeOrgName?.trim() || t("common.your_organization_2")
  notifyAlert({
    kind: "cloud",
    severity: "info",
    title: t("devices.this_computer_was_disconnected_from_sign_in", { organization }),
    dedupeKey: "computer-disconnected-sign-out",
  })
}
