export function posthogUiHost(apiHost: string | undefined = process.env.NEXT_PUBLIC_POSTHOG_HOST): string {
  return apiHost === "https://eu.i.posthog.com" ? "https://eu.posthog.com" : "https://us.posthog.com";
}

export function posthogPersonUrl(
  distinctId: string,
  projectKey: string | undefined = process.env.NEXT_PUBLIC_POSTHOG_KEY,
  apiHost: string | undefined = process.env.NEXT_PUBLIC_POSTHOG_HOST,
): string | null {
  const key = projectKey?.trim();
  if (!key || !distinctId) return null;
  return `${posthogUiHost(apiHost)}/project/${encodeURIComponent(key)}/person/${encodeURIComponent(distinctId)}`;
}
