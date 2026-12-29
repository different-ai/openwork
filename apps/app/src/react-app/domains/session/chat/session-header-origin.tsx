import { Cloud, Laptop } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useComputerHeaderFilled } from "../surface/composer/session-computer-header";

export function SessionHeaderOrigin({ local, connected, layoutActive }: { local: boolean; connected: boolean; layoutActive?: boolean }) {
  if (useComputerHeaderFilled("primary")) return null;
  const where = local ? t("composer.computer_picker_tooltip_this") : t("composer.computer_picker_tooltip_remote");
  const connection = connected ? t("composer.computer_picker_tooltip_connected") : t("composer.computer_picker_tooltip_not_connected");
  return (
    <PublicPart path="session.header.origin" active={layoutActive} value={{ Icon: local ? Laptop : Cloud, local, connected }}>
      {({ Icon }) => <Tooltip>
        <TooltipTrigger
          render={
            <span className="relative ms-1 inline-flex size-6 shrink-0 items-center justify-center text-dls-secondary" data-session-header-origin={local ? "local" : "remote"}>
              <Icon className="size-4" strokeWidth={1.5} />
              <span className={cn("absolute end-0.5 top-0.5 size-1.5 rounded-full ring-2 ring-background", connected ? "bg-green-9" : "bg-amber-9")} />
            </span>
          }
        />
        <TooltipContent>{t("composer.computer_picker_tooltip_status", { where, connection })}</TooltipContent>
      </Tooltip>}
    </PublicPart>
  );
}
