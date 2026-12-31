import type { ReactNode, Ref } from "react";

import { cn } from "@/lib/utils";

export function ComposerFrame({ children, lifted = false, panelRef, topAccessory }: {
  children: ReactNode;
  lifted?: boolean;
  panelRef?: Ref<HTMLDivElement>;
  topAccessory?: ReactNode;
}) {
  return (
    <div ref={panelRef} data-composer-frame="" className={cn(
      "@container/composer relative overflow-visible rounded-[18px]",
      lifted
        ? "bg-card shadow-[var(--dls-composer-shadow)] transition-shadow duration-150 ease-out focus-within:shadow-[var(--dls-composer-shadow-focus)] motion-reduce:transition-none"
        : "border border-dls-border bg-dls-surface transition-all",
    )}>
      {topAccessory ? <div className="relative z-10">{topAccessory}</div> : null}
      {children}
    </div>
  );
}
