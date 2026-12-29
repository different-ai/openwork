/** @jsxImportSource react */
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import type { AppearanceViewProps } from "../pages/appearance-view";
import { useUiStateStore } from "../../../shell/ui-state-store";
import {
  LayoutSection,
  LayoutSectionDescription,
  LayoutSectionHeader,
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutSectionTitle,
} from "../settings-layout";

interface WindowSectionProps
  extends Pick<AppearanceViewProps, "busy" | "hideTitlebar" | "toggleHideTitlebar"> {}

export function WindowSection(props: WindowSectionProps) {
  const applicationMenuVisible = useUiStateStore((state) => state.applicationMenuVisible);
  const setApplicationMenuVisible = useUiStateStore((state) => state.setApplicationMenuVisible);

  return (
    <LayoutSection>
      <PublicPart path="settings.appearance.window.heading" value={{ label: t("settings.window_title") }}>
        {({ label }) => (
          <LayoutSectionHeader>
            <LayoutSectionTitle>{label}</LayoutSectionTitle>
            <LayoutSectionDescription>{t("settings.window_appearance_desc")}</LayoutSectionDescription>
          </LayoutSectionHeader>
        )}
      </PublicPart>

      <PublicPart path="settings.appearance.window.hideTitlebar" value={{ label: t("settings.hide_titlebar"), disabled: props.busy }}>
        {({ label }) => (
          <LayoutSectionItem>
            <LayoutSectionItemHeader>
              <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
              <LayoutSectionItemDescription>{t("settings.hide_titlebar_desc")}</LayoutSectionItemDescription>
              <LayoutSectionItemHeaderActions>
                <Switch
                  aria-label={label}
                  checked={props.hideTitlebar}
                  disabled={props.busy}
                  onCheckedChange={props.toggleHideTitlebar}
                />
              </LayoutSectionItemHeaderActions>
            </LayoutSectionItemHeader>
          </LayoutSectionItem>
        )}
      </PublicPart>

      <LayoutSectionItem className="hidden windows:flex linux:flex">
        <PublicPart path="settings.appearance.window.menuBar" value={{ label: "Display menu bar", disabled: props.busy }}>
          {({ label }) => (
            <LayoutSectionItemHeader>
              <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
              <LayoutSectionItemDescription>Show the native desktop menu bar.</LayoutSectionItemDescription>
              <LayoutSectionItemHeaderActions>
                <Switch
                  aria-label={label}
                  checked={applicationMenuVisible}
                  disabled={props.busy}
                  onCheckedChange={setApplicationMenuVisible}
                />
              </LayoutSectionItemHeaderActions>
            </LayoutSectionItemHeader>
          )}
        </PublicPart>
      </LayoutSectionItem>
    </LayoutSection>
  );
}
