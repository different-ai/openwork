import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseDeploymentCapabilities } from "@openwork/types/den/deployment-capabilities";
import { INVITE_EMAIL_NOTICES, INVITE_SUBMIT_LABELS, InvitationEmailNotSentError, inviteEmailAvailability, parseInvitationEmailNotSent } from "../../_lib/invitation-email";
import { InvitationSaved } from "./invitation-saved";

const noop = () => undefined;
const SAVED = "The invitation is saved, but no email was sent: this deployment has no email service set up. Share the invite link with them yourself, or ask the deployment administrator to set up email.";

function capabilities(email: Record<string, unknown> | null) {
  return parseDeploymentCapabilities({
    version: 1,
    aiGateway: false,
    serviceReadiness: {
      version: 2,
      checkedAt: null,
      checking: false,
      services: email ? [{ id: "email", dependencies: [], checkedAt: null, lastSuccessAt: null, stale: true, ...email }] : [],
    },
  });
}

test("a saved invitation whose email was not sent says so and offers its link, never success", () => {
  const html = renderToStaticMarkup(<InvitationSaved email="teammate@example.com" message={SAVED} copied={false} copyError={null} onCopyLink={noop} onDone={noop} />);
  assert.match(html, /The invitation is saved, but no email was sent/);
  assert.match(html, /teammate@example\.com<\/span> is in the member list as Pending/);
  assert.match(html, /The link works only for that email address/);
  assert.match(html, /data-testid="invite-saved-copy-link"[^>]*>(?:(?!<\/button>).)*Copy invite link/s);
  assert.doesNotMatch(html, /Invite sent|was sent to|join-org|invite=/, "no claim of delivery and no link in the page");
});

test("copying confirms, and a refused copy says why", () => {
  assert.match(renderToStaticMarkup(<InvitationSaved email="a@example.com" message={SAVED} copied copyError={null} onCopyLink={noop} onDone={noop} />), /Invite link copied/);
  assert.match(renderToStaticMarkup(<InvitationSaved email="a@example.com" message={SAVED} copied={false} copyError="Needs the “Invite people” permission." onCopyLink={noop} onDone={noop} />), /Needs the “Invite people” permission\./);
});

test("only the saved-without-email answer is read as one", () => {
  const saved = parseInvitationEmailNotSent({ error: "invitation_email_failed", reason: "email_not_configured", message: SAVED, invitationId: "invitation_1", memberId: "member_1" });
  assert.deepEqual(saved, { reason: "email_not_configured", message: SAVED, invitationId: "invitation_1", memberId: "member_1" });
  assert.equal(parseInvitationEmailNotSent({ error: "invitation_email_failed", reason: "email_not_configured", message: SAVED, invitationId: "invitation_1" })?.memberId, null);
  assert.equal(parseInvitationEmailNotSent({ error: "member_exists", message: "That email address is already a member of this organization." }), null);
  assert.equal(parseInvitationEmailNotSent({ error: "invitation_email_failed", reason: "email_not_configured", message: SAVED }), null);
  const error = new InvitationEmailNotSentError(saved ?? { reason: "resend_network", message: "", invitationId: "", memberId: null });
  assert.equal(error.message, SAVED);
  assert.equal(error.invitationId, "invitation_1");
});

test("the invite form says up front when no email will go out", () => {
  assert.equal(inviteEmailAvailability(undefined), "available");
  assert.equal(inviteEmailAvailability(capabilities(null)), "available");
  assert.equal(inviteEmailAvailability(capabilities({ configured: false, state: "not_configured", reason: "not_configured" })), "not_set_up");
  assert.equal(inviteEmailAvailability(capabilities({ configured: false, state: "misconfigured", reason: "missing_configuration" })), "not_set_up");
  assert.equal(inviteEmailAvailability(capabilities({ configured: true, state: "misconfigured", reason: "authentication_failed" })), "not_working");
  assert.equal(inviteEmailAvailability(capabilities({ configured: true, state: "unreachable", reason: "timeout" })), "not_working");
  assert.equal(inviteEmailAvailability(capabilities({ configured: true, state: "unknown", reason: "not_checked" })), "available");
  assert.equal(inviteEmailAvailability(capabilities({ configured: true, state: "ready", reason: "email_verified" })), "available");
  assert.equal(INVITE_SUBMIT_LABELS.not_set_up, "Save invitation");
  assert.equal(INVITE_SUBMIT_LABELS.available, "Send invite");
  assert.match(INVITE_EMAIL_NOTICES.not_set_up, /no invitation email is sent/);
});
