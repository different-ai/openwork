import { createContext, use, type ReactNode } from "react";
import { OpenTargetProvider, useOpenTargets } from "@/lib/target-provider";

export const ClientlessFileActionsEnabled = createContext(false);

export function ClientlessFileActionProvider({ children, alwaysIsolate }: { children: ReactNode; alwaysIsolate?: boolean }) {
  const { sessionId, onOpenTarget, unifiedFileActionsEnabled } = useOpenTargets();
  const featureEnabled = use(ClientlessFileActionsEnabled);
  const enabled = unifiedFileActionsEnabled ?? featureEnabled;
  if (!enabled && !alwaysIsolate) return children;
  return <OpenTargetProvider sessionId={sessionId} onOpenTarget={onOpenTarget} unifiedFileActionsEnabled={enabled}>
    {children}
  </OpenTargetProvider>;
}
