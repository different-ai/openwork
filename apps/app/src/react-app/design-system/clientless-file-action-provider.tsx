import type { ReactNode } from "react";
import { OpenTargetProvider, useOpenTargets } from "@/lib/target-provider";

export function ClientlessFileActionProvider({ children }: { children: ReactNode }) {
  const { sessionId, onOpenTarget } = useOpenTargets();
  return <OpenTargetProvider sessionId={sessionId} onOpenTarget={onOpenTarget}>{children}</OpenTargetProvider>;
}
