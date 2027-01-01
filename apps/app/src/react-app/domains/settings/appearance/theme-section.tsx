/** @jsxImportSource react */
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { isThemeMode, type ThemeMode } from "@/app/theme";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { t } from "@/i18n";
import type { AppearanceViewProps } from "../pages/appearance-view";
import {
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemFootnote,
  LayoutSectionItemHeader,
  LayoutSectionItemTitle,
} from "../settings-layout";

interface ThemeSectionProps
  extends Pick<AppearanceViewProps, "busy" | "themeMode" | "setThemeMode" | "grayThemeEnabled"> {}

export function ThemeSection(props: ThemeSectionProps) {
  return (
    <LayoutSectionItem className="items-center">
      <PublicPart path="settings.appearance.theme.heading" value={{ label: t("settings.theme_title") }}>
        {({ label }) => (
          <LayoutSectionItemHeader className="w-full">
            <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
            <LayoutSectionItemDescription>{t("settings.appearance_hint")}</LayoutSectionItemDescription>
          </LayoutSectionItemHeader>
        )}
      </PublicPart>

      <ThemePicker
        className="pt-1"
        busy={props.busy}
        themeMode={props.themeMode}
        setThemeMode={props.setThemeMode}
        grayThemeEnabled={props.grayThemeEnabled}
      />

      <PublicPart path="settings.appearance.theme.footnote" value={{ label: t("settings.theme_system_hint") }}>
        {({ label }) => (
          <LayoutSectionItemFootnote>{label}</LayoutSectionItemFootnote>
        )}
      </PublicPart>
    </LayoutSectionItem>
  );
}

interface ThemePickerProps {
  className?: string;
  busy: boolean;
  themeMode: ThemeMode;
  setThemeMode: (value: ThemeMode) => void;
  grayThemeEnabled?: boolean;
}

function ThemePicker(props: ThemePickerProps) {
  return (
    <PublicPart path="settings.appearance.theme.picker" value={{ disabled: props.busy }}>
      <ToggleGroup
        value={[props.themeMode]}
        onValueChange={(value) => {
          const mode = value[0];
          if (isThemeMode(mode)) props.setThemeMode(mode);
        }}
        disabled={props.busy}
        className={cn("w-full gap-6 max-w-xl", props.className)}
      >
        <ThemePickerItem
          value="system"
          label={t("settings.theme_system")}
        >
          <ThemePreview value="system" />
          <ThemePickerLabel>{t("settings.theme_system")}</ThemePickerLabel>
        </ThemePickerItem>
        <ThemePickerItem
          value="light"
          label={t("settings.theme_light")}
        >
          <ThemePreview value="light" className="bg-white" />
          <ThemePickerLabel>{t("settings.theme_light")}</ThemePickerLabel>
        </ThemePickerItem>
        <ThemePickerItem
          value="dark"
          label={t("settings.theme_dark")}
        >
          <ThemePreview value="dark" className="bg-black" />
          <ThemePickerLabel>{t("settings.theme_dark")}</ThemePickerLabel>
        </ThemePickerItem>
        {props.grayThemeEnabled || props.themeMode === "gray" ? <ThemePickerItem
          value="gray"
          label={t("settings.theme_gray")}
        >
          <ThemePreview value="gray" />
          <ThemePickerLabel>{t("settings.theme_gray")}</ThemePickerLabel>
        </ThemePickerItem> : null}
      </ToggleGroup>
    </PublicPart>
  );
}

interface ThemePickerItemProps {
  value: ThemeMode;
  label: string;
  children: ReactNode;
}

function ThemePickerItem(props: ThemePickerItemProps) {
  return (
    <ToggleGroupItem
      value={props.value}
      aria-label={props.label}
      className="group/theme h-auto flex-1 flex-col gap-3 rounded-sm p-0 hover:bg-transparent aria-pressed:bg-transparent"
    >
      {props.children}
    </ToggleGroupItem>
  );
}

interface ThemePreviewProps {
  value: ThemeMode;
  className?: string;
}

function ThemePreview(props: ThemePreviewProps) {
  return (
    <PublicPart path="settings.appearance.theme.preview" value={{ mode: props.value }}>
      <div
        className={cn(
          "aspect-4/3 w-full overflow-hidden rounded-md border transition-shadow group-data-pressed/theme:ring-2 group-data-pressed/theme:ring-primary group-data-pressed/theme:ring-offset-2 group-data-pressed/theme:ring-offset-background group-hover/theme:ring-1 group-hover/theme:ring-primary/40 group-hover/theme:ring-offset-2 group-hover/theme:ring-offset-background",
          props.className,
        )}
      >
        {props.value === "system" && (
          <div className="flex h-full">
            <div className="w-1/2 bg-white" />
            <div className="w-1/2 bg-black" />
          </div>
        )}
        {props.value === "gray" && (
          <div className="flex h-full">
            <div className="w-1/3 bg-(--palette-gray-frame)" />
            <div className="flex w-2/3 items-end bg-(--palette-gray-page) p-2">
              <div className="h-1/5 w-full rounded-full bg-(--palette-gray-field)" />
            </div>
          </div>
        )}
      </div>
    </PublicPart>
  );
}

interface ThemePickerLabelProps {
  children: string;
}

function ThemePickerLabel(props: ThemePickerLabelProps) {
  return (
    <span className="text-sm text-muted-foreground group-data-pressed/theme:text-foreground">
      {props.children}
    </span>
  );
}
