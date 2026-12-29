/** @jsxImportSource react */
import { useState, type Ref } from "react";

import {
  PageDescription,
  PageHeader,
  PageTitle,
  PageTitlebarRegion,
} from "@/components/page";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  BotIcon,
  GithubIcon,
  MessageCircleIcon,
  SearchIcon,
  SkipForwardIcon,
  UsersIcon,
} from "lucide-react";
import { t } from "@/i18n";

export type AttributionSource =
  | "ai_assistant"
  | "search"
  | "social"
  | "github"
  | "friend_or_colleague";

type AttributionOption = {
  source: AttributionSource;
  label: string;
  description: string;
  icon: typeof BotIcon;
};

const options: AttributionOption[] = [
  {
    source: "ai_assistant",
    get label() { return t("onboarding.an_ai_assistant"); },
    get description() { return t("onboarding.chatgpt_claude_gemini_perplexity"); },
    icon: BotIcon,
  },
  {
    source: "search",
    get label() { return t("onboarding.search"); },
    get description() { return t("onboarding.google_bing_duckduckgo"); },
    icon: SearchIcon,
  },
  {
    source: "social",
    get label() { return t("onboarding.social_media"); },
    get description() { return t("onboarding.x_linkedin_youtube_reddit"); },
    icon: MessageCircleIcon,
  },
  {
    source: "github",
    get label() { return t("onboarding.github_or_open_source_community"); },
    get description() { return t("onboarding.repos_stars_awesome_lists"); },
    icon: GithubIcon,
  },
  {
    source: "friend_or_colleague",
    get label() { return t("onboarding.a_friend_or_colleague"); },
    get description() { return t("onboarding.someone_recommended_it_directly"); },
    icon: UsersIcon,
  },
];

type AttributionStepProps = {
  ref?: Ref<HTMLDivElement>;
  onSubmit: (source: AttributionSource, aiPrompt?: string) => void;
  onSkip: () => void;
};

export function AttributionStep({ ref, onSubmit, onSkip }: AttributionStepProps) {
  const [aiSelected, setAiSelected] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");

  return (
    <div ref={ref} className="fixed inset-0 z-50 flex items-center justify-center bg-background">
      <PageTitlebarRegion />

      <div className="relative z-10 mx-6 w-full max-w-md rounded-3xl border border-border bg-background px-8 py-10">
        <PageHeader className="mb-8 text-center">
          <PageTitle>{t("onboarding.how_did_you_hear_about_openwork")}</PageTitle>
          <PageDescription>
            {t("onboarding.one_quick_question_it_helps_us_know")}
          </PageDescription>
        </PageHeader>

        {aiSelected ? (
          <div className="space-y-3">
            <div className="text-sm font-medium text-foreground">
              {t("onboarding.what_did_you_ask_the_ai")}
            </div>
            <Textarea
              autoFocus
              value={aiPrompt}
              onChange={(event) => setAiPrompt(event.target.value)}
              placeholder={t("onboarding.e_g_best_open_source_alternative_to")}
              rows={3}
            />
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onSubmit("ai_assistant")}
              >
                {t("onboarding.skip_this_part")}
              </Button>
              <Button size="sm" onClick={() => onSubmit("ai_assistant", aiPrompt)}>
                {t("extensions.add_picker_continue")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {options.map((option) => (
              <button
                key={option.source}
                type="button"
                className="flex w-full items-start gap-4 rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-accent"
                onClick={() => {
                  if (option.source === "ai_assistant") {
                    setAiSelected(true);
                    return;
                  }
                  onSubmit(option.source);
                }}
              >
                <option.icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                <div>
                  <div className="text-sm font-medium text-foreground">
                    {option.label}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {option.description}
                  </div>
                </div>
              </button>
            ))}

            <div className="pt-1 text-center">
              <Button variant="ghost" size="sm" onClick={onSkip}>
                <SkipForwardIcon className="mr-1.5 size-3.5" />
                {t("question_modal.skip")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
