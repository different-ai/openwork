import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { OrganizationVerification } from "@/react-app/infra/organization-session"
import { DenReauthNotice } from "./den-reauth-notice"
import { t } from "@/i18n"

export default function OrganizationVerificationDialog({ pending }: { pending: OrganizationVerification }) {
  return <Dialog open onOpenChange={open => { if (!open) pending.cancel() }}>
    <DialogContent>
      <DialogTitle>{t("cloud.confirm_your_identity")}</DialogTitle>
      <DenReauthNotice
        organizationSettings
        ssoSlug={pending.ssoSlug}
        title={pending.ssoSlug ? t("cloud.sign_in_with_sso") : t("cloud.verify_in_your_browser")}
        description={pending.ssoSlug ? t("cloud.after_signing_in_review_your_sso_settings") : t("cloud.after_verification_openwork_will_retry_this")}
        onVerified={pending.verify}
        onCancel={pending.cancel}
      />
    </DialogContent>
  </Dialog>
}
