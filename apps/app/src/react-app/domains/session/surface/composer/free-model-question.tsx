import { KEYLESS_PROVIDER_ID } from "@/app/constants";
import type { ModelRef } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { currentLocale, t } from "@/i18n";
import { ComposerApprovalHeader, ComposerApprovalPanel } from "@/react-app/design-system/composer-approval-panel";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import { modelRefKey } from "@/react-app/kernel/model-ref-key";
import type { FreeModel, FreeModelNotice } from "../../models/free-model-chain";

function freeModelLabel(model: FreeModel, suggested: boolean) {
  const rated = model.rating === null ? model.title : t("session.free_model_rated", { model: model.title, rating: model.rating.toLocaleString(currentLocale()) });
  return suggested ? t("session.free_model_suggested", { model: rated }) : rated;
}

export function FreeModelQuestion(props: {
  question: FreeModelNotice;
  selectedModel: ModelRef;
  selectedTitle: string;
  onChoose: (model: ModelRef) => void;
  onAnswer: (model: ModelRef | null) => void;
}) {
  const { previous, options, blind, reason } = props.question;
  const [suggested] = options;
  const selectedKey = modelRefKey(props.selectedModel);
  const changed = selectedKey !== modelRefKey(previous);
  const choice = changed ? props.selectedModel : suggested;
  const notes = [
    blind?.some((model) => modelRefKey(model) === modelRefKey(choice)) ? t("session.free_model_no_images") : null,
    choice.providerID === KEYLESS_PROVIDER_ID ? t("session.free_model_training") : null,
  ].filter(Boolean);
  const items = options.map((model) => ({ value: modelRefKey(model), label: freeModelLabel(model, model === suggested), logo: model.maker }));
  if (changed && !items.some((item) => item.value === selectedKey)) items.push({ value: selectedKey, label: props.selectedTitle, logo: props.selectedModel.providerID });
  return (
    <ComposerApprovalPanel data-testid="free-model-question">
      <ComposerApprovalHeader icon={<ProviderIcon providerId={previous.maker} providerName={previous.title} size={16} />}
        title={t(reason === "limit" ? "session.free_model_ask_limit" : "session.free_model_ask_unavailable", { previous: previous.title })}
        actions={<>
          <Select value={modelRefKey(choice)} items={items} onValueChange={(value) => {
            const model = options.find((option) => modelRefKey(option) === value);
            if (model) props.onChoose({ providerID: model.providerID, modelID: model.modelID });
          }}>
            <SelectTrigger size="sm" aria-label={t("models.change_model")}><SelectValue /></SelectTrigger>
            <SelectContent className="w-auto min-w-(--anchor-width)">
              <SelectGroup>{items.map((item) => <SelectItem key={item.value} value={item.value}>
                <ProviderIcon providerId={item.logo} providerName={item.label} size={16} className="self-center" />
                {item.label}
              </SelectItem>)}</SelectGroup>
            </SelectContent>
          </Select>
          <Button type="button" variant="ghost" size="sm" onClick={() => props.onAnswer(null)}>{t("projects.later")}</Button>
          <Button type="button" size="sm" onClick={() => props.onAnswer(choice)}>{t("session.free_model_go_on")}</Button>
        </>}>
        {notes.length ? notes.join(" ") : null}
      </ComposerApprovalHeader>
    </ComposerApprovalPanel>
  );
}
