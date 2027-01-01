import { ChevronRight } from "lucide-react";
import { PublicPart } from "@openwork/ui/modules";
import { ProviderIcon } from "./provider-icon";

export function ProviderChoice({ providerId, name, detail }: {
  providerId: string;
  name: string;
  detail?: string;
}) {
  return (
    <PublicPart path="connections.provider.choice" value={{ providerId }}>
      <span className="flex size-5 shrink-0 items-center justify-center text-foreground dark:[&_img]:rounded-md dark:[&_img]:bg-white dark:[&_img]:p-0.5">
        <ProviderIcon providerId={providerId} providerName={name} size={20} />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{name}</span>
      {detail ? <span className="shrink-0 truncate text-xs font-normal text-muted-foreground">{detail}</span> : null}
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
    </PublicPart>
  );
}

export const providerChoiceClass = "flex h-11 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors duration-150";
