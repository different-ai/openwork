import { X } from "lucide-react";
import { KEYLESS_PROVIDER_ID } from "@/app/constants";
import type { ModelRef } from "@/app/types";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { modelRefKey } from "@/react-app/kernel/model-ref-key";
import type { FreeModelNotice } from "../../models/free-model-chain";

export function FreeModelNote(props: {
  notice?: FreeModelNotice | null;
  selectedModel: ModelRef;
  onChangeModel: () => void;
  onDismiss?: () => void;
}) {
  const { notice, onDismiss } = props;
  const suggested = notice?.options.at(0);
  if (!notice || notice.onAnswer || modelRefKey(suggested ?? notice.previous) !== modelRefKey(props.selectedModel)) return null;
  const names = { previous: notice.previous.title, next: suggested?.title ?? "" };
  const change = !suggested ? t("session.free_models_used_up")
    : notice.reason === "limit" ? t("session.free_model_limit", names) : t("session.free_model_unavailable", names);
  return (
    <div data-testid="free-model-note" role="status" className="mt-2 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      <span>{suggested?.providerID === KEYLESS_PROVIDER_ID ? `${change} ${t("session.free_model_training")}` : change}</span>
      <PublicPart path="composer.freeModel.note.change" value={{ label: t("dashboard.change") }}>
        {({ label }) => <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={props.onChangeModel}>{label}</Button>}
      </PublicPart>
      {onDismiss ? <PublicPart path="composer.freeModel.note.dismiss" value={{ label: t("session.free_model_dismiss"), Icon: X }}>
        {({ label, Icon }) => <Button variant="ghost" size="icon" className="ml-auto size-6" aria-label={label} onClick={onDismiss}>
          <Icon className="size-3.5" aria-hidden="true" />
        </Button>}
      </PublicPart> : null}
    </div>
  );
}
