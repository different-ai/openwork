import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { OrganizationVerification } from "@/react-app/infra/organization-session"
import { DenReauthNotice } from "./den-reauth-notice"

export default function OrganizationVerificationDialog({ pending }: { pending: OrganizationVerification }) {
  return <Dialog open onOpenChange={open => { if (!open) pending.cancel() }}>
    <DialogContent>
      <DialogTitle>Confirm your identity</DialogTitle>
      <DenReauthNotice
        organizationSettings
        title="Verify in your browser"
        description="After verification, OpenWork will retry this change once."
        onVerified={pending.verify}
        onCancel={pending.cancel}
      />
    </DialogContent>
  </Dialog>
}

