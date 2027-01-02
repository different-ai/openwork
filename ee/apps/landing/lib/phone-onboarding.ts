export const phoneOnboarding = { href: "https://web.openworklabs.com", label: "Try OpenWork free" };

export function supportsPhoneOnboarding(agent: string) {
  return /\b(iPhone|iPod|Windows Phone)\b/i.test(agent) || (/\bAndroid\b/i.test(agent) && /\bMobile\b/i.test(agent));
}
