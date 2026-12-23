import { useState } from "react";
import type { DenClient } from "@/app/lib/den";
import type { RemoteDevice } from "@openwork/types/den/remote-devices";
import { DeviceDialog } from "../domains/settings/pages/devices-view";

export default function CloudSandboxDialog({ client, org, onClose }: { client: DenClient; org: string; onClose: () => void }) {
  const [device, setDevice] = useState<RemoteDevice | null>(null);
  return <DeviceDialog key={device?.id ?? "register"} computersEnabled
    context={{ client, organizationId: org, ready: true, queryRoot: ["den", "automations", org] }}
    action={device ? { kind: "rename", device } : { kind: "register" }}
    onRegistered={registered => {
      if (registered.access === "mine" && ["daytona", "freestyle"].includes(registered.provider) && registered.platform === "linux") setDevice(registered);
      else onClose();
    }}
    onClose={onClose} />;
}
