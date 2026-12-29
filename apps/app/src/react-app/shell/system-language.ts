import type { QueryClient } from "@tanstack/react-query";

import { createDenClient, readDenSettings } from "@/app/lib/den";
import { savedLanguage, setLocale, systemLanguage } from "@/i18n";
import { DEPLOYMENT_FEATURE_STALE_MS, deploymentFeaturesQueryKey } from "@/react-app/domains/session/status/use-deployment-feature";

const FEATURE_WAIT_MS = 1_500;

export async function startInSystemLanguage(queryClient: QueryClient): Promise<void> {
  if (savedLanguage()) return;
  const language = systemLanguage(window.navigator.languages);
  if (language === "en") return;
  const settings = readDenSettings();
  try {
    const features = await queryClient.fetchQuery({
      queryKey: deploymentFeaturesQueryKey(settings),
      queryFn: () => createDenClient(settings).getDeploymentFeatures({ timeoutMs: FEATURE_WAIT_MS }),
      staleTime: DEPLOYMENT_FEATURE_STALE_MS,
      retry: false,
    });
    if (features.systemLanguage === true) setLocale(language);
  } catch (error) {
    console.warn("Could not check whether to start in the computer's language:", error);
  }
}
