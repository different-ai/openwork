import type { DesktopFreePreferences } from "@/app/lib/openwork-server";

type FreeClient = {
  setDesktopFreeEnabled(enabled: boolean): Promise<DesktopFreePreferences>;
  desktopFreePreferences(): Promise<DesktopFreePreferences>;
};

export async function saveFreePreference(client: FreeClient, enabled: boolean) {
  try {
    return await client.setDesktopFreeEnabled(enabled);
  } catch {
    return client.desktopFreePreferences().catch(() => null);
  }
}
