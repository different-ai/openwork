export function denApiUrl() {
  return (process.env.DEN_API_URL?.trim() || "https://api.openworklabs.com").replace(/\/+$/, "");
}

export async function landingFeatureEnabled(key: string): Promise<boolean> {
  try {
    const response = await fetch(`${denApiUrl()}/v1/features`, { next: { revalidate: 60 } });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("features" in body)) return false;
    const features: unknown = body.features;
    return Boolean(features && typeof features === "object" && key in features && Reflect.get(features, key) === true);
  } catch {
    return false;
  }
}
