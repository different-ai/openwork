import { useControlPlaneDisplay as useDisplay } from "@/react-app/infra/control-plane-display";
import { useCloudSession } from "./cloud-session-provider";

export { resolveControlPlaneDisplay } from "@/react-app/infra/control-plane-display";

export function useControlPlaneDisplay(brandAppName?: string | null) {
  const { baseUrl } = useCloudSession();
  return useDisplay({ baseUrl, brandAppName });
}
