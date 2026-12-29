import type { BrowserPanelTab } from "./panel-tab-store";
import { t } from "@/i18n";

export const browserOperationLabels: Record<string, string> = {
  get observe() { return t("session.reading_this_page"); }, get site_tools() { return t("session.finding_website_tools"); }, get site_tool() { return t("session.using_a_website_tool"); },
  get navigate() { return t("app.opening_a_page"); }, get click() { return t("session.clicking_a_control"); }, get fill() { return t("session.entering_text"); }, get key() { return t("session.using_the_keyboard"); }, get scroll() { return t("session.scrolling"); },
  get website_blocked() { return t("session.this_website_is_blocked"); }, get browser_disabled() { return t("session.browser_control_is_disabled"); },
  get stale_observation() { return t("session.a_fresh_page_view_is_needed"); }, get stale_tool() { return t("session.website_tools_have_changed"); }, get user_denied() { return t("session.the_action_was_declined"); },
  get needs_attention() { return t("session.review_this_page"); }, get sign_in_required() { return t("session.sign_in_directly_in_this_browser"); }, get payment_required() { return t("session.enter_payment_details_in_this_browser"); }, get timeout() { return t("session.check_the_page_before_continuing"); },
  get result_withheld() { return t("session.website_result_was_kept_private"); },
};

export function browserNeedsPerson(tab: BrowserPanelTab | null | undefined): boolean {
  return tab?.browserTask?.status === "needs_attention";
}

export function browserStatusLabel(tab: BrowserPanelTab | null | undefined): string {
  if (!tab) return t("session.no_page_open");
  if (browserNeedsPerson(tab)) return t("session.remote_task_status_needs_you");
  const task = tab.browserTask;
  if (task?.status === "paused") return t("session.you_have_control");
  if (task?.status === "running") return browserOperationLabels[task.operation ?? ""] ?? t("session.working_on_this_page");
  if (tab.status === "suspended") return t("session.suspended");
  if (tab.status === "loading" || tab.status === "restoring") return t("settings.loading");
  if (tab.loadError) return t("session.page_did_not_load");
  return t("connect.row_chip_ready");
}
