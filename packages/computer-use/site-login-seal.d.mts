export interface SiteLoginPayload {
  v: 1;
  sessionId: string;
  origin: string;
  expiresAt: number;
  logins: { name: string; username: string; label: string; version: number; value: string }[];
}

export function createSiteLoginKey(options?: { privateJwk?: { kty: "OKP"; crv: "X25519"; x: string; d: string } }): { publicKey: string; open(sealed: string): SiteLoginPayload };
export function sealSiteLogins(publicKey: string, payload: SiteLoginPayload): string;
