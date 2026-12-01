import type { DeploymentCapabilities } from "@openwork/types/den/deployment-capabilities";
import { z } from "zod";

const emailNotSentSchema = z.object({
  error: z.literal("invitation_email_failed"),
  reason: z.enum(["email_not_configured", "resend_rejected", "resend_network", "nodemailer_rejected"]),
  message: z.string().min(1),
  invitationId: z.string().min(1),
  memberId: z.string().min(1).nullable().catch(null),
});

export type InvitationEmailNotSent = Omit<z.infer<typeof emailNotSentSchema>, "error">;

export type InvitationSavedWithoutEmail = {
  organizationId: string | null;
  email: string;
  invitationId: string;
  message: string;
};

export class InvitationEmailNotSentError extends Error {
  readonly invitationId: string;
  readonly memberId: string | null;
  readonly reason: InvitationEmailNotSent["reason"];

  constructor(saved: InvitationEmailNotSent) {
    super(saved.message);
    this.name = "InvitationEmailNotSentError";
    this.invitationId = saved.invitationId;
    this.memberId = saved.memberId;
    this.reason = saved.reason;
  }
}

export function parseInvitationEmailNotSent(payload: unknown): InvitationEmailNotSent | null {
  const parsed = emailNotSentSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { error: _error, ...saved } = parsed.data;
  return saved;
}

export type InviteEmailAvailability = "available" | "not_set_up" | "not_working";

export function inviteEmailAvailability(capabilities: DeploymentCapabilities | undefined): InviteEmailAvailability {
  const email = capabilities?.serviceReadiness?.services.find((service) => service.id === "email");
  if (!email) return "available";
  if (!email.configured) return "not_set_up";
  return email.state === "misconfigured" || email.state === "unreachable" ? "not_working" : "available";
}

export const INVITE_EMAIL_NOTICES: Record<Exclude<InviteEmailAvailability, "available">, string> = {
  not_set_up: "This deployment has no email service, so no invitation email is sent. The invitation is saved and you get its link to share yourself.",
  not_working: "The last check of this deployment's email service failed, so the invitation email may not go out. If it doesn't, the invitation is still saved and you get its link to share yourself.",
};

export const INVITE_SUBMIT_LABELS: Record<InviteEmailAvailability, string> = {
  available: "Send invite",
  not_working: "Send invite",
  not_set_up: "Save invitation",
};
