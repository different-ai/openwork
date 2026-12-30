/** @jsxImportSource react */
import type { ThemeMode } from "@/app/theme";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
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
  const projects = props.projects;
  return (
    <LayoutStack>
      <ThemeSection {...props} />
      {projects?.available && <>
        <Separator />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PublicPart path="settings.appearance.projects.heading" value={{ label: t("projects.layout") }}>
            {({ label }) => (
              <div className="min-w-48 flex-1 text-sm">
                <h3 className="font-medium">{label}</h3>
                <p className="mt-1 text-muted-foreground">{t("projects.description")}</p>
              </div>
            )}
          </PublicPart>
          <PublicPart path="settings.appearance.projects.switchLayout" value={{ label: projects.active ? t("projects.classic") : t("projects.switch"), disabled: projects.busy }}>
            {({ label }) => (
              <Button variant="outline" size="sm" disabled={projects.busy}
                onClick={() => void projects.switchLayout(!projects.active)}>
                {label}
              </Button>
            )}
          </PublicPart>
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
