import { X } from "lucide-react";
import { KEYLESS_PROVIDER_ID } from "@/app/constants";
import type { ModelRef } from "@/app/types";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { modelRefKey } from "@/react-app/kernel/model-ref-key";
import type { FreeModelNotice } from "../../models/free-model-chain";

export function FreeModelNote(props: {
  notice?: FreeModelNotice | null;
  selectedModel: ModelRef;
  onChange: () => void;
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
      <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={props.onChange}>{t("dashboard.change")}</Button>
      {onDismiss ? <Button variant="ghost" size="icon" className="ml-auto size-6" aria-label={t("session.free_model_dismiss")} onClick={onDismiss}>
        <X className="size-3.5" aria-hidden="true" />
      </Button> : null}
    </div>
  );
}
