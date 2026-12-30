/** @jsxImportSource react */
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LANGUAGE_OPTIONS, t } from "@/i18n";
import type { AppearanceViewProps } from "../pages/appearance-view";
import {
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
} from "../settings-layout";

interface LanguageSectionProps extends Pick<AppearanceViewProps, "busy" | "language" | "setLanguage"> {}

export function LanguageSection(props: LanguageSectionProps) {
  return (
    <PublicPart path="settings.appearance.language" value={{ label: t("settings.language"), disabled: props.busy }}>
      {({ label }) => (
        <LayoutSectionItem>
          <LayoutSectionItemHeader>
            <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
            <PublicPart path="settings.appearance.language.description" value={{ label: t("settings.language.description") }}>
              {({ label }) => (
                <LayoutSectionItemDescription>{label}</LayoutSectionItemDescription>
              )}
            </PublicPart>

            <LayoutSectionItemHeaderActions>
              <div className="w-64 max-w-full">
                <Select
                  value={props.language}
                  items={LANGUAGE_OPTIONS}
                  onValueChange={(value) => {
                    if (value) props.setLanguage(value);
                  }}
                  disabled={props.busy}
                >
                  <SelectTrigger className="w-full" aria-label={label}>
                    <SelectValue placeholder={label} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {LANGUAGE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.nativeName}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </LayoutSectionItemHeaderActions>
          </LayoutSectionItemHeader>
        </LayoutSectionItem>
      )}
    </PublicPart>
  );
}
