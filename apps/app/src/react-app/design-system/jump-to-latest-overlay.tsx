import { ArrowDown } from "lucide-react";

import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { t } from "@/i18n";

export function JumpToLatestOverlay({
  visible,
  onJumpToLatest,
}: {
  visible: boolean;
  onJumpToLatest: (behavior?: ScrollBehavior) => void;
}) {
  const isMobile = useIsMobile();
  if (!visible) return null;

  if (isMobile && !isDesktopRuntime()) {
    return (
      <div className="pointer-events-none absolute bottom-2 left-1/2 z-30 -translate-x-1/2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          data-jump-to-latest
          className="pointer-events-auto size-11 rounded-full shadow-(--dls-card-shadow) motion-reduce:transition-none"
          onClick={() => onJumpToLatest("smooth")}
        >
          <ArrowDown aria-hidden="true" strokeWidth={1.5} />
          <span className="sr-only">{t("common.jump_to_latest")}</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute bottom-2 left-1/2 z-30 flex -translate-x-1/2 justify-center">
      <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-dls-border bg-dls-surface/95 p-1 shadow-(--dls-card-shadow) backdrop-blur-md">
        <button
          type="button"
          data-jump-to-latest
          className="rounded-full px-3 py-1.5 text-xs text-dls-text transition-colors hover:bg-dls-hover"
          onClick={() => onJumpToLatest("smooth")}
        >
          {t("common.jump_to_latest")}
        </button>
      </div>
    </div>
  );
}
