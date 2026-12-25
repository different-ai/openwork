/** @jsxImportSource react */
import type { ThemeMode } from "@/app/theme";
import { isDesktopRuntime } from "@/app/utils";
import { t, type Language } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { LanguageSection } from "../appearance/language-section";
import { ThemeSection } from "../appearance/theme-section";
import { WindowSection } from "../appearance/window-section";
import { LayoutStack } from "../settings-layout";

export type AppearanceViewProps = {
  projects?: { available: boolean; active: boolean; busy: boolean; switchLayout: (enable: boolean) => Promise<void> };
  busy: boolean;
  themeMode: ThemeMode;
  setThemeMode: (value: ThemeMode) => void;
  grayThemeEnabled?: boolean;
  language: Language;
  setLanguage: (value: Language) => void;
  hideTitlebar: boolean;
  toggleHideTitlebar: () => void;
};

export function AppearanceView(props: AppearanceViewProps) {
  return (
    <LayoutStack>
      <ThemeSection {...props} />
      {props.projects?.available && <>
        <Separator />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-48 flex-1 text-sm">
            <h3 className="font-medium">{t("projects.layout")}</h3>
            <p className="mt-1 text-muted-foreground">{t("projects.description")}</p>
          </div>
          <Button variant="outline" size="sm" disabled={props.projects.busy}
            onClick={() => void props.projects?.switchLayout(!props.projects.active)}>
            {props.projects.active ? t("projects.classic") : t("projects.switch")}
          </Button>
        </div>
      </>}
      <Separator />
      <LanguageSection {...props} />
      {isDesktopRuntime() ? (
        <>
          <Separator />
          <WindowSection {...props} />
        </>
      ) : null}
    </LayoutStack>
  );
}
