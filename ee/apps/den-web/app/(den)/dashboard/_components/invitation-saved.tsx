"use client";

import { Check, Copy } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";

export type InvitationSavedProps = {
  email: string;
  message: string;
  copied: boolean;
  copyError: string | null;
  onCopyLink: () => void;
  onDone: () => void;
};

export function InvitationSaved({ email, message, copied, copyError, onCopyLink, onDone }: InvitationSavedProps) {
  return (
    <div className="grid gap-4" data-testid="invite-saved">
      <DenNotice tone="warning" message={message} />
      <p className="text-[13px] leading-5 text-gray-600">
        <span className="break-all font-medium text-gray-900">{email}</span> is in the member list as Pending. The link works only for that email address, until the invitation expires or is canceled.
      </p>
      {copyError ? <DenNotice tone="error" message={copyError} /> : null}
      <div className="flex justify-end gap-2 pt-1">
        <DenButton variant="secondary" data-testid="invite-saved-done" onClick={onDone}>Done</DenButton>
        <DenButton variant="primary" icon={copied ? Check : Copy} data-testid="invite-saved-copy-link" onClick={onCopyLink}>
          {copied ? "Invite link copied" : "Copy invite link"}
        </DenButton>
      </div>
    </div>
  );
}
