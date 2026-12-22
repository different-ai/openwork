import { z } from "zod";

const hostSchema = z.object({
  zone: z.string().min(1),
  host: z.string().min(1),
  exceedsProviderHostLimit: z.boolean().catch(false),
});

const recordSchema = z.object({
  domain: z.string().min(1),
  dnsName: z.string().min(1),
  hosts: z.array(hostSchema).min(1),
});

const checkSchema = z.object({
  domain: z.string().min(1),
  status: z.enum(["verified", "not_found", "wrong_value", "misplaced", "lookup_failed"]),
  dnsName: z.string().min(1),
  publishedName: z.string().nullable().catch(null),
  message: z.string(),
});

const failureSchema = z.object({
  error: z.literal("sso_domain_not_verified"),
  reason: z.enum(["not_verified", "challenge_expired", "connection_changed"]),
  message: z.string().min(1),
  domains: z.array(checkSchema).catch([]),
  domainVerificationToken: z.string().min(1).nullable().catch(null),
  domainVerificationExpiresAt: z.string().min(1).nullable().catch(null),
});

const challengeSchema = z.object({
  domainVerificationToken: z.string().min(1),
  domainVerificationExpiresAt: z.string().min(1).nullable().catch(null),
});

export type SsoDomainHost = z.infer<typeof hostSchema>;
export type SsoDomainRecord = z.infer<typeof recordSchema>;
export type SsoDomainCheck = z.infer<typeof checkSchema>;
export type SsoDomainCheckStatus = SsoDomainCheck["status"];
export type SsoDomainChallenge = { token: string; expiresAt: string | null };
export type SsoDomainVerificationFailure = {
  reason: z.infer<typeof failureSchema>["reason"];
  message: string;
  domains: SsoDomainCheck[];
  challenge: SsoDomainChallenge | null;
};

export const SSO_DOMAIN_CHECK_LABELS: Record<SsoDomainCheckStatus, string> = {
  verified: "Verified",
  not_found: "No record found",
  wrong_value: "Different value",
  misplaced: "Wrong name",
  lookup_failed: "Lookup failed",
};

export function parseSsoDomainRecords(raw: unknown, fallback: Array<{ domain: string; dnsName: string }>, fallbackHost: string): SsoDomainRecord[] {
  const parsed = z.array(recordSchema).min(1).safeParse(raw);
  if (parsed.success) return parsed.data;
  return fallback.map((entry) => ({
    domain: entry.domain,
    dnsName: entry.dnsName,
    hosts: [{ zone: entry.domain, host: fallbackHost, exceedsProviderHostLimit: false }],
  }));
}

export function parseSsoDomainChallenge(payload: unknown): SsoDomainChallenge | null {
  const parsed = challengeSchema.safeParse(payload);
  return parsed.success ? { token: parsed.data.domainVerificationToken, expiresAt: parsed.data.domainVerificationExpiresAt } : null;
}

export function parseSsoDomainVerificationFailure(payload: unknown): SsoDomainVerificationFailure | null {
  const parsed = failureSchema.safeParse(payload);
  if (!parsed.success) return null;
  return {
    reason: parsed.data.reason,
    message: parsed.data.message,
    domains: parsed.data.domains,
    challenge: parsed.data.domainVerificationToken
      ? { token: parsed.data.domainVerificationToken, expiresAt: parsed.data.domainVerificationExpiresAt }
      : null,
  };
}

export function formatSsoDomainChallengeExpiry(expiresAt: string | null): string {
  const date = expiresAt ? new Date(expiresAt) : null;
  if (!date || Number.isNaN(date.getTime())) return "This value stops working seven days after it was issued.";
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);
  return `This value stops working on ${day} (UTC). After that a new value is issued.`;
}
