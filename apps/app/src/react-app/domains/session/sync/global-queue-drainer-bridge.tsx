/** @jsxImportSource react */
import { useEffect, useEffectEvent } from "react";

import { markFeatureUsed } from "@/app/lib/den";
import { useEnterpriseActivationRequired } from "@/react-app/domains/cloud/enterprise-activation-gate";
import { useDesktopFeature } from "../status/use-desktop-feature";
import { startGlobalQueueDrainer } from "./global-queue-drainer";
import { startQueuedDraftPersistence } from "./queued-draft-persistence";
import { registerRetiredErrorFence } from "./sync-stream-lifecycle";

const RETIRED_ERROR_FENCE_FEATURE = "workspaceSyncRetiredErrorFence";

export function GlobalQueueDrainerBridge() {
  useEffect(() => startQueuedDraftPersistence(), []);
  if (useEnterpriseActivationRequired()) return null;
  return <ActivatedGlobalQueueDrainerBridge />;
}

function ActivatedGlobalQueueDrainerBridge() {
  const retiredErrorFenceEnabled = useDesktopFeature(RETIRED_ERROR_FENCE_FEATURE);
  const checkRetiredErrorFence = useEffectEvent(() => {
    if (!retiredErrorFenceEnabled) return false;
    markFeatureUsed(RETIRED_ERROR_FENCE_FEATURE);
    return true;
  });
  useEffect(() => {
    const unregisterFence = registerRetiredErrorFence(() => checkRetiredErrorFence());
    const stopDrainer = startGlobalQueueDrainer();
    return () => {
      stopDrainer();
      unregisterFence();
    };
  }, []);
  return null;
}
