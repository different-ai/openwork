/** @jsxImportSource react */
import type { Ref } from "react";
import {
  Page,
  PageDescription,
  PageHeader,
  PageTitle,
  PageTitlebarRegion,
} from "@/components/page";
import { Button } from "@/components/ui/button";
import { KeyRoundIcon, SkipForwardIcon, SparklesIcon } from "lucide-react";
import { t } from "@/i18n";

type ProviderSelectionStepProps = {
  ref?: Ref<HTMLDivElement>;
  showOpenWorkModels?: boolean;
  onOpenWorkModels: () => void;
  onBringYourOwn: () => void;
  onSkip: () => void;
};

export function ProviderSelectionStep({
  ref,
  showOpenWorkModels = true,
  onOpenWorkModels,
  onBringYourOwn,
  onSkip,
}: ProviderSelectionStepProps) {
  return (
    <div ref={ref} className="fixed inset-0 z-50 flex items-center justify-center bg-background">
      <PageTitlebarRegion />

      <div className="relative z-10 mx-6 w-full max-w-md rounded-3xl border border-border bg-background px-8 py-10">
        <PageHeader className="mb-8 text-center">
          <PageTitle>{t("onboarding.power_your_first_task")}</PageTitle>
          <PageDescription>
            {t("onboarding.choose_how_to_connect_a_model_you")}
          </PageDescription>
        </PageHeader>

        <div className="space-y-3">
          {showOpenWorkModels ? (
            <button
              type="button"
              className="flex w-full items-start gap-4 rounded-xl border border-blue-7/50 bg-blue-2/30 p-4 text-left transition-colors hover:bg-blue-3/40"
              onClick={onOpenWorkModels}
            >
              <SparklesIcon className="mt-0.5 size-5 shrink-0 text-blue-10" />
              <div>
                <div className="text-sm font-medium text-foreground">
                  {t("onboarding.use_openwork_models")}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {t("onboarding.pay_through_openwork_cloud_and_skip_api")}
                </div>
              </div>
            </button>
          ) : null}

          <button
            type="button"
            className="flex w-full items-start gap-4 rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-accent"
            onClick={onBringYourOwn}
          >
            <KeyRoundIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
            <div>
              <div className="text-sm font-medium text-foreground">
                {t("onboarding.bring_your_own_api_key")}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {t("onboarding.connect_openai_anthropic_google_or_another")}
              </div>
            </div>
          </button>

          <div className="pt-1 text-center">
            <Button variant="ghost" size="sm" onClick={onSkip}>
              <SkipForwardIcon className="mr-1.5 size-3.5" />
              {t("onboarding.skip_and_use_the_free_model")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
