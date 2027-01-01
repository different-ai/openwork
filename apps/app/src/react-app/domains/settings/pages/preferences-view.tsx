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
import { Switch } from "@/components/ui/switch";

import { t } from "@/i18n";
import { isElectronRuntime, isMacPlatform } from "@/app/utils";
import { isFollowUpDefault, isLinkOpenDestination, type FollowUpDefault, type LinkOpenDestination } from "@/react-app/kernel/local-preferences-storage";
import {
  DESKTOP_NOTIFICATION_PREFERENCE_VALUES,
  isDesktopNotificationPreference,
  type DesktopNotificationPreference,
} from "@/react-app/kernel/desktop-notification-preferences";
import {
  LayoutSection,
  LayoutSectionDescription,
  LayoutSectionHeader,
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemFootnote,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutSectionTitle,
  LayoutStack,
} from "../settings-layout";
import { DesktopIntegrationSection } from "../desktop-integration-section";
import type { ModelOption } from "@/app/types";
import { useChatModelSettings } from "@/react-app/kernel/chat-model-context";
import { personalChoice, sameChatModel } from "@/react-app/kernel/chat-defaults";
import { modelTitle } from "@/react-app/kernel/model-display";
import { modelRefKey } from "@/react-app/kernel/model-ref-key";

function PersonalDefaultModel({ options, busy }: { options: readonly ModelOption[]; busy: boolean }) {
  const { save, personal, locked, pending, localOnly } = useChatModelSettings();
  if (!save) return null;
  const choices = options.filter(option => !option.disabled && !option.gatewayAuthorization && (isElectronRuntime() || personalChoice(option)));
  const current = personal && choices.find(option => sameChatModel(option, personal));
  const unavailable = personal && !current;
  const disabled = locked || pending || busy || (!personal && !choices.length);
  const items = [
    { value: "inherit", label: localOnly ? "Choose automatically" : "Use my team’s default" },
    ...(unavailable ? [{ value: "unavailable", label: "Saved model unavailable", disabled: true }] : []),
    ...choices.map(option => ({
      value: modelRefKey(option),
      label: [option.description ? `${modelTitle(option)} (${option.description})` : modelTitle(option),
        option.problem ?? (localOnly || !personalChoice(option) ? "This device" : null)].filter(Boolean).join(" — "),
      disabled: Boolean(option.problem),
    })),
  ];
  return <PublicPart path="settings.general.preferences.model.default" value={{ label: "Default model", locked, disabled }}>
    {({ label }) => <LayoutSectionItem>
      <LayoutSectionItemHeader>
        <div className="min-w-0">
          <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
          <LayoutSectionItemDescription>
            {locked ? "Everyone’s starting model is locked. Your choice stays saved. You can still switch in a chat."
              : unavailable || current?.problem ? "Your saved model is unavailable. New chats use the next available default."
              : localOnly || (current && !personalChoice(current)) ? "Applies to new chats on this device."
              : "Applies to new chats on web and desktop. Project and workspace defaults take priority."}
          </LayoutSectionItemDescription>
        </div>
        <LayoutSectionItemHeaderActions>
          <Select items={items} disabled={disabled} value={current ? modelRefKey(current) : unavailable ? "unavailable" : "inherit"}
            onValueChange={value => {
              if (!value || disabled) return;
              const choice = choices.find(option => modelRefKey(option) === value);
              if (value === "inherit" || (choice && !choice.problem)) void save(choice ?? null);
            }}>
            <SelectTrigger aria-label={label} className="max-w-[min(19rem,70vw)]">
              <SelectValue className="min-w-0">{value => <span className="truncate">{items.find(item => item.value === value)?.label}</span>}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" className="w-max min-w-(--anchor-width) max-w-[min(26rem,calc(100vw-2rem))]"><SelectGroup>
              {items.map(item => <SelectItem key={item.value} value={item.value} disabled={"disabled" in item && item.disabled}
                className="[&>span:first-child]:min-w-0 [&>span:first-child]:shrink [&>span:first-child]:whitespace-normal [&>span:first-child]:wrap-anywhere">{item.label}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
        </LayoutSectionItemHeaderActions>
      </LayoutSectionItemHeader>
    </LayoutSectionItem>}
  </PublicPart>;
}

export type PreferencesViewProps = {
  scope?: string;
  modelOptions?: readonly ModelOption[];
  busy: boolean;
  showThinking: boolean;
  onToggleShowThinking: () => void;
  autoCompactContext: boolean;
  autoCompactContextBusy: boolean;
  onToggleAutoCompactContext: () => void;
  analyticsEnabled: boolean;
  onToggleAnalytics: () => void;
  followUpDefault: FollowUpDefault;
  onFollowUpDefaultChange: (value: FollowUpDefault) => void;
  keepAwake: boolean;
  onToggleKeepAwake: () => void;
  desktopNotifications: DesktopNotificationPreference;
  onDesktopNotificationsChange: (value: DesktopNotificationPreference) => void;
  linkOpenDestination: LinkOpenDestination;
  onLinkOpenDestinationChange: (value: LinkOpenDestination) => void;
};

function desktopNotificationPreferenceLabel(value: DesktopNotificationPreference) {
  switch (value) {
    case "important":
      return t("settings.desktop_notifications.important");
    case "all":
      return t("settings.desktop_notifications.all");
    case "off":
      return t("settings.desktop_notifications.off");
  }
}

export function PreferencesView(props: PreferencesViewProps) {
  const compactionDisabled = props.busy || props.autoCompactContextBusy;
  const linkDestinationItems = [
    { value: "openwork", label: "OpenWork" },
    { value: "external", label: t("settings.links.external") },
  ];
  const followUpItems = [
    { value: "queue", label: t("settings.follow_up.queue") },
    { value: "steer", label: t("settings.follow_up.steer") },
  ];
  const followUpModifier = isMacPlatform() ? "⌘" : "Ctrl";
  const desktopNotificationItems = DESKTOP_NOTIFICATION_PREFERENCE_VALUES.map((value) => ({
    value,
    label: desktopNotificationPreferenceLabel(value),
  }));

  return (
    <LayoutStack>
      <LayoutSection>
        <PublicPart path="settings.general.preferences.model.heading" value={{ label: t("settings.model_title") }}>
          {({ label }) => (
            <LayoutSectionHeader>
              <LayoutSectionTitle>{label}</LayoutSectionTitle>
              {props.scope ? null : <LayoutSectionDescription>{t("settings.model_section_desc")}</LayoutSectionDescription>}
            </LayoutSectionHeader>
          )}
        </PublicPart>

        {props.modelOptions && <PersonalDefaultModel options={props.modelOptions} busy={props.busy} />}
        <PublicPart path="settings.general.preferences.model.reasoning" value={{ label: t("settings.show_model_reasoning"), disabled: props.busy }}>
          {({ label }) => (
            <LayoutSectionItem>
              <LayoutSectionItemHeader>
                <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                <LayoutSectionItemDescription>{t("settings.show_model_reasoning_desc")}</LayoutSectionItemDescription>
                <LayoutSectionItemHeaderActions>
                  <Switch
                    aria-label={label}
                    checked={props.showThinking}
                    disabled={props.busy}
                    onCheckedChange={props.onToggleShowThinking}
                  />
                </LayoutSectionItemHeaderActions>
              </LayoutSectionItemHeader>
            </LayoutSectionItem>
          )}
        </PublicPart>

        <PublicPart path="settings.general.preferences.model.compaction" value={{ label: t("settings.auto_compact"), disabled: compactionDisabled }}>
          {({ label }) => (
            <LayoutSectionItem>
              <LayoutSectionItemHeader>
                <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                <LayoutSectionItemDescription>{props.scope ? t("project_settings.auto_compact_desc") : t("settings.auto_compact_desc")}</LayoutSectionItemDescription>
                <LayoutSectionItemHeaderActions>
                  <Switch
                    aria-label={label}
                    checked={props.autoCompactContext}
                    disabled={compactionDisabled}
                    onCheckedChange={props.onToggleAutoCompactContext}
                  />
                </LayoutSectionItemHeaderActions>
              </LayoutSectionItemHeader>
              {props.scope ? <LayoutSectionItemFootnote>{props.scope}</LayoutSectionItemFootnote> : null}
            </LayoutSectionItem>
          )}
        </PublicPart>
      </LayoutSection>

      <LayoutSection>
        <PublicPart path="settings.general.preferences.followUp.heading" value={{ label: t("settings.follow_up.title") }}>
          {({ label }) => (
            <LayoutSectionHeader>
              <LayoutSectionTitle>{label}</LayoutSectionTitle>
              <LayoutSectionDescription>{t("settings.follow_up.section_desc")}</LayoutSectionDescription>
            </LayoutSectionHeader>
          )}
        </PublicPart>
        <PublicPart path="settings.general.preferences.followUp.enter" value={{ label: t("settings.follow_up.enter") }}>
          {({ label }) => (
            <LayoutSectionItem>
              <LayoutSectionItemHeader>
                <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                <LayoutSectionItemDescription>
                  {t(props.followUpDefault === "steer" ? "settings.follow_up.enter_desc_steer" : "settings.follow_up.enter_desc_queue", { modifier: followUpModifier })}
                </LayoutSectionItemDescription>
                <LayoutSectionItemHeaderActions>
                  <Select
                    items={followUpItems}
                    value={props.followUpDefault}
                    onValueChange={(value) => {
                      if (isFollowUpDefault(value)) props.onFollowUpDefaultChange(value);
                    }}
                  >
                    <SelectTrigger className="w-52" aria-label={label}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {followUpItems.map(({ value, label }) => (
                          <SelectItem key={value} value={value}>{label}</SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </LayoutSectionItemHeaderActions>
              </LayoutSectionItemHeader>
            </LayoutSectionItem>
          )}
        </PublicPart>
      </LayoutSection>

      <LayoutSection>
        <PublicPart path="settings.general.preferences.notifications.heading" value={{ label: t("settings.desktop_notifications.title") }}>
          {({ label }) => (
            <LayoutSectionHeader>
              <LayoutSectionTitle>{label}</LayoutSectionTitle>
              <LayoutSectionDescription>{t("settings.desktop_notifications.section_desc")}</LayoutSectionDescription>
            </LayoutSectionHeader>
          )}
        </PublicPart>

        <PublicPart path="settings.general.preferences.notifications.mode" value={{ label: t("settings.desktop_notifications.mode"), disabled: props.busy }}>
          {({ label }) => (
            <LayoutSectionItem>
              <LayoutSectionItemHeader>
                <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                <LayoutSectionItemDescription>{t("settings.desktop_notifications.mode_desc")}</LayoutSectionItemDescription>
                <LayoutSectionItemHeaderActions>
                  <div className="w-44 max-w-full">
                    <Select
                      value={props.desktopNotifications}
                      items={desktopNotificationItems}
                      onValueChange={(value) => {
                        if (isDesktopNotificationPreference(value)) {
                          props.onDesktopNotificationsChange(value);
                        }
                      }}
                      disabled={props.busy}
                    >
                      <SelectTrigger className="w-full" aria-label={label}>
                        <SelectValue placeholder={t("settings.desktop_notifications.off")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {DESKTOP_NOTIFICATION_PREFERENCE_VALUES.map((value) => (
                            <SelectItem key={value} value={value}>
                              {desktopNotificationPreferenceLabel(value)}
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
      </LayoutSection>

      {isElectronRuntime() ? (
        <LayoutSection>
          <PublicPart path="settings.general.preferences.power.heading" value={{ label: t("settings.power_title") }}>
            {({ label }) => (
              <LayoutSectionHeader>
                <LayoutSectionTitle>{label}</LayoutSectionTitle>
              </LayoutSectionHeader>
            )}
          </PublicPart>

          <PublicPart path="settings.general.preferences.power.keepAwake" value={{ label: t("settings.keep_awake"), disabled: props.busy }}>
            {({ label }) => (
              <LayoutSectionItem>
                <LayoutSectionItemHeader>
                  <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                  <LayoutSectionItemDescription>{t("settings.keep_awake_desc")}</LayoutSectionItemDescription>
                  <LayoutSectionItemHeaderActions>
                    <Switch
                      aria-label={label}
                      checked={props.keepAwake}
                      disabled={props.busy}
                      onCheckedChange={props.onToggleKeepAwake}
                    />
                  </LayoutSectionItemHeaderActions>
                </LayoutSectionItemHeader>
              </LayoutSectionItem>
            )}
          </PublicPart>
        </LayoutSection>
      ) : null}

      <DesktopIntegrationSection />

      {isElectronRuntime() ? (
        <LayoutSection>
          <PublicPart path="settings.general.preferences.browser.heading" value={{ label: t("settings.browser_title") }}>
            {({ label }) => (
              <LayoutSectionHeader>
                <LayoutSectionTitle>{label}</LayoutSectionTitle>
                <LayoutSectionDescription>{t("settings.browser_section_desc")}</LayoutSectionDescription>
              </LayoutSectionHeader>
            )}
          </PublicPart>

          <PublicPart path="settings.general.preferences.browser.links" value={{ label: t("settings.links.open_in") }}>
            {({ label }) => (
              <LayoutSectionItem>
                <LayoutSectionItemHeader className="min-h-10 items-center">
                  <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                  <LayoutSectionItemDescription>{t("settings.links.open_in_desc")}</LayoutSectionItemDescription>
                  <LayoutSectionItemHeaderActions className="self-center">
                    <Select
                      value={props.linkOpenDestination}
                      items={linkDestinationItems}
                      onValueChange={(value) => {
                        if (isLinkOpenDestination(value)) props.onLinkOpenDestinationChange(value);
                      }}
                    >
                      <SelectTrigger className="w-44" aria-label={label}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {linkDestinationItems.map(({ value, label }) => (
                            <SelectItem key={value} value={value}>{label}</SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </LayoutSectionItemHeaderActions>
                </LayoutSectionItemHeader>
              </LayoutSectionItem>
            )}
          </PublicPart>
        </LayoutSection>
      ) : null}

      <LayoutSection>
        <PublicPart path="settings.general.preferences.privacy.heading" value={{}}>
          <LayoutSectionHeader>
            <LayoutSectionTitle>{t("settings.privacy_title")}</LayoutSectionTitle>
            <LayoutSectionDescription>{t("settings.privacy_section_desc")}</LayoutSectionDescription>
          </LayoutSectionHeader>
        </PublicPart>

        <PublicPart path="settings.general.preferences.privacy.analytics" value={{ disabled: props.busy }}>
          <LayoutSectionItem>
            <LayoutSectionItemHeader>
              <LayoutSectionItemTitle>{t("settings.analytics_toggle")}</LayoutSectionItemTitle>
              <LayoutSectionItemDescription>{t("settings.analytics_toggle_desc")}</LayoutSectionItemDescription>
              <LayoutSectionItemHeaderActions>
                <Switch
                  aria-label={t("settings.analytics_toggle")}
                  checked={props.analyticsEnabled}
                  disabled={props.busy}
                  onCheckedChange={props.onToggleAnalytics}
                />
              </LayoutSectionItemHeaderActions>
            </LayoutSectionItemHeader>
          </LayoutSectionItem>
        </PublicPart>
      </LayoutSection>

    </LayoutStack>
  );
}
