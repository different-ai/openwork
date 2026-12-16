# Member password recovery without email

`memberPasswordRecovery` · Self-hosted only · Owner: @reachjalil · Off by default

When a single-workspace installation has no email transport, **Forgot password?** directs people to their administrator instead of promising an email. The flag controls whether an administrator can issue a link, not whether the sign-in page reports missing email.

![Password recovery guidance without email](recovery-help.png)

## Help a member sign in

1. Enable **Member password recovery** under Features. Sign in as a deployment operator who is also an owner or admin of this workspace.
2. Verify the person's identity using a trusted channel. In **Members**, open their actions and select **Copy password reset link**. Confirm the address. If asked, sign in again.
3. Send the link directly to that person in a private channel. Anyone with the link can choose a new password. Do not put it in a ticket, log or shared chat.
4. The member chooses their own password and signs in again. Resetting the password signs them out of existing sessions. It does not verify their email or change their role.

![Confirm the member before copying a reset link](reset-link.png)

## Limits and rollback

Each link expires after 15 minutes and works once. Turning the feature off prevents new links. Links already issued continue to work until used or expired. Review the member password recovery audit event for the administrator and target, not the link itself.

This is for existing local password accounts, not SSO, pending invitations, removed members, owners, deployment operators or the caller's own account. For an owner lockout, contact the deployment operator to restore the normal email or identity provider recovery path. The first-administrator setup code is not a recovery tool.
