import { useQuery } from "@tanstack/react-query";
import type { Notification } from "@openwork/types/den/notifications";

import type { DenClient } from "@/app/lib/den";
import { openDesktopUrl } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { toast } from "@/components/ui/sonner";
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations";
import { useOrgFeature } from "@/react-app/domains/cloud/use-org-feature";
import { notifyDesktopEvent } from "./desktop-notifications";
import { notifyEvent } from "./notifications";
import { NOTIFY_POLL_MS, nextWatermark, notificationsToShow } from "./notify-watch";
import { t } from "@/i18n";

const WATERMARK_KEY_PREFIX = "openwork.notifyWatermark.v1:";
const claimedHere = new Set<string>();

function readWatermark(organizationId: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(`${WATERMARK_KEY_PREFIX}${organizationId}`));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeWatermark(organizationId: string, watermark: number) {
  try {
    window.localStorage.setItem(`${WATERMARK_KEY_PREFIX}${organizationId}`, String(watermark));
  } catch {
  }
}

function show(notification: Notification) {
  const body = notification.message === notification.title ? "" : notification.message;
  const link = notification.link;
  notifyEvent({ kind: "system", severity: "info", title: notification.title, body: body || undefined, dedupeKey: `notify:${notification.id}` });
  notifyDesktopEvent({ type: "notification", title: notification.title, body });
  toast(notification.title, {
    id: `notify:${notification.id}`,
    description: body || undefined,
    duration: 15_000,
    action: link ? { label: t("den.open"), onClick: () => void openDesktopUrl(link) } : undefined,
  });
}

async function showWaitingNotifications(client: Pick<DenClient, "listMyNotifications" | "claimDesktopNotification">, organizationId: string) {
  const notifications = await client.listMyNotifications(organizationId);
  const now = Date.now();
  const watermark = readWatermark(organizationId);
  const due = notificationsToShow(notifications, watermark, now).filter((notification) => !claimedHere.has(notification.id));
  writeWatermark(organizationId, nextWatermark(notifications, watermark, now));
  for (const notification of due) {
    claimedHere.add(notification.id);
    const claimed = await client.claimDesktopNotification(organizationId, notification.id).catch(() => {
      claimedHere.delete(notification.id);
      return false;
    });
    if (claimed) show(notification);
  }
  return notifications.length;
}

export function NotifyDesktopWatcher() {
  const enabled = useOrgFeature("notify", { desktopOnly: true });
  const { client, organizationId, ready } = useAutomationsDenContext();
  const scope = enabled && ready && isDesktopRuntime() && client && organizationId ? { client, organizationId } : null;
  useQuery({
    queryKey: ["den", "notifications", "desktop", organizationId],
    queryFn: () => scope ? showWaitingNotifications(scope.client, scope.organizationId) : 0,
    enabled: scope !== null,
    refetchInterval: NOTIFY_POLL_MS,
    refetchIntervalInBackground: true,
    retry: false,
  });
  return null;
}
