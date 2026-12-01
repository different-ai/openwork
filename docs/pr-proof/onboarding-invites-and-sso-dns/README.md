# Invitations without email, and the SSO domain record

Screenshots of Den web running this branch against a local Den API and a
throwaway database. Every name, address, id and value in them is synthetic.

## How they were taken

- Den API ran with the mail settings a stock managed AWS install has:
  `OPENWORK_DEV_MODE=0`, `SMTP_PORT=587`, `SMTP_SECURE=false`, and no host,
  sender or key. No mail server existed; the API log shows seven send
  attempts, all ending in `email_not_configured`, and none sent.
- DNS answers were supplied in-process through `setSsoDomainTxtLookupForTest`.
  No record was published and no lookup left the machine for these domains.
- A separate headless Chrome was driven over CDP at 1440 × 1000 and at
  390 × 844. In every capture `scrollWidth - innerWidth` was 0.
- The three "before" captures are the same steps on `dev` at `ccc812fb43`,
  same database.

## Before

| | |
| --- | --- |
| ![Invite fails with a bare error](./01-before-invite.png) | The invitation is saved, but the dialog shows only an error and the new person is not in the list. |
| ![Email shows Misconfigured](./02-before-diagnostics.png) | Diagnostics reports Email as Misconfigured although no mail service was chosen. |
| ![A 62-character host](./03-before-sso-record.png) | The Host / name is 62 characters. A failed check answered with the text `invalid_request`. |

## After: invitations

| | |
| --- | --- |
| ![The form says no email is sent](./04-invite-form.png) | The form says up front that no email goes out; the button reads Save invitation. |
| ![Invitation saved](./05-invite-saved.png) | The saved state names what happened, the person is Pending behind it, and Copy invite link put a `/join-org?invite=…` link on the clipboard. |
| ![The form on a phone](./06-invite-form-phone.png) | The same form at 390 wide. |
| ![Invitation saved on a phone](./07-invite-saved-phone.png) | The same saved state at 390 wide. |
| ![Email shows Not set up](./08-diagnostics.png) | Diagnostics reports Email as Not set up. |

## After: SSO domain record

| | |
| --- | --- |
| ![The record to publish](./09-sso-record.png) | Host / name is 41 characters and equals the API's `domainVerificationHost`; Full DNS name equals the name that is looked up. The value shows when it stops working. |
| ![The domain was added twice](./10-sso-wrong-name.png) | With the value published at `<name>.<domain>.<domain>`, the check says so and names the Host to enter. It does not verify. |
| ![An expired value is replaced](./11-sso-expired-value.png) | After the stored value was expired in the database, the check shows a new value and why. |
| ![Two domains, one published](./12-sso-several-domains.png) | Each domain gets its own result; one published record of two does not verify the connection. |
| ![A subdomain on a phone](./13-sso-subdomain-phone.png) | A subdomain lists one Host / name per DNS zone it can be managed in, at 390 wide. |
| ![Wrong name on a phone](./14-sso-wrong-name-phone.png) | The wrong-name result at 390 wide. |

Also driven, without a capture kept here: no record ("No record found"),
another value at the right name ("Different value"), and the verified state,
at both widths.
