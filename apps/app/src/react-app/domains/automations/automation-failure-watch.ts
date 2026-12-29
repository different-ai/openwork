import type { AutomationList } from "@openwork/types/automations";

import { isMissedAutomationRun } from "./automation-format";
import { t } from "@/i18n";

export type AutomationFailureNotice = {
  runId: string;
  automationId: string;
  name: string;
  title: string;
  body: string;
  missed?: { desktopRunsAhead: boolean };
};

export type MissedRunOffer = { run: "desktop" | "cloud" | null; moveToCloud: boolean };

const NAME_LIMIT = 80;

function shortName(name: string): string {
  const trimmed = name.trim() || t("automations.an_automation");
  return trimmed.length > NAME_LIMIT ? `${trimmed.slice(0, NAME_LIMIT - 1)}…` : trimmed;
}

export function automationFailureNotices(
  items: AutomationList["items"],
  watermark: number | null,
): { notices: AutomationFailureNotice[]; watermark: number } {
  const finished = items.flatMap((item) => {
    const run = item.latestRun;
    return run && typeof run.finishedAt === "number" ? [{ item, run, finishedAt: run.finishedAt }] : [];
  });
  const latest = finished.reduce((max, entry) => Math.max(max, entry.finishedAt), watermark ?? 0);
  if (watermark === null) return { notices: [], watermark: latest };
  const notices = finished
    .filter((entry) => entry.finishedAt > watermark)
    .sort((a, b) => a.finishedAt - b.finishedAt)
    .flatMap(({ item, run }): AutomationFailureNotice[] => {
      const name = shortName(item.automation.name);
      const notice = { runId: run.id, automationId: item.automation.id, name };
      if (isMissedAutomationRun(run)) {
        if (item.automation.state === "archived" || item.automation.state === "needs_attention") return [];
        return [{
          ...notice,
          title: t("automations.didnt_run", { name }),
          body: run.error?.message.trim() || t("automations.no_desktop_picked_this_run_up_in"),
          missed: {
            desktopRunsAhead: item.automation.state === "active" && item.automation.nextDueAt !== null
              && (item.revision.executionTarget ?? "desktop") === "desktop",
          },
        }];
      }
      if (run.status !== "failed") return [];
      const needsConnection = run.error?.code === "connection_action_required";
      return [{
        ...notice,
        title: needsConnection ? t("automations.needs_a_connection", { name }) : t("automations.failed", { name }),
        body: run.error?.message.trim() || t("automations.the_run_stopped_before_it_finished_open"),
      }];
    });
  return { notices, watermark: latest };
}

export function missedRunOffer(input: { desktopRunsAhead: boolean; onDesktop: boolean; cloudAvailable: boolean }): MissedRunOffer {
  return {
    run: input.onDesktop ? "desktop" : input.cloudAvailable ? "cloud" : null,
    moveToCloud: input.cloudAvailable && input.desktopRunsAhead,
  };
}

export function missedRunBody(reason: string, offer: MissedRunOffer): string {
  if (!offer.run) return t("automations.keep_openwork_open_and_signed_in_on", { reason });
  const run = offer.run === "cloud" ? t("automations.run_it_in_the_cloud_now") : t("automations.run_it_now");
  return offer.moveToCloud
    ? t("automations.or_move_it_to_the_cloud_so", { reason, run })
    : t("automations.to_catch_up", { reason, run });
}
