import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { OrganizationVerification } from "@/react-app/infra/organization-session"
import { DenReauthNotice } from "./den-reauth-notice"

export default function OrganizationVerificationDialog({ pending }: { pending: OrganizationVerification }) {
  return <Dialog open onOpenChange={open => { if (!open) pending.cancel() }}>
    <DialogContent>
      <DialogTitle>Confirm your identity</DialogTitle>
      <DenReauthNotice
        organizationSettings
        ssoSlug={pending.ssoSlug}
        title={pending.ssoSlug ? "Sign in with SSO" : "Verify in your browser"}
        description={pending.ssoSlug ? "After signing in, review your SSO settings and save again." : "After verification, OpenWork will retry this change once."}
        onVerified={pending.verify}
        onCancel={pending.cancel}
      />
    </DialogContent>
  </Dialog>
}
