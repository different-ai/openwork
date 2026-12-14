import type { Notification } from "@openwork/types/den/notifications";

export const NOTIFY_CATCH_UP_MS = 24 * 60 * 60 * 1000;
export const NOTIFY_POLL_MS = 20_000;

function waitsForDesktop(notification: Notification): boolean {
  return notification.deliveries.some((delivery) => delivery.destination === "desktop" && delivery.status === "queued");
}

export function notificationsToShow(notifications: readonly Notification[], watermark: number | null, now: number): Notification[] {
  const since = watermark ?? now - NOTIFY_CATCH_UP_MS;
  return notifications
    .filter((notification) => Date.parse(notification.createdAt) > since && waitsForDesktop(notification))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function nextWatermark(notifications: readonly Notification[], watermark: number | null, now: number): number {
  const newest = notifications.reduce((latest, notification) => Math.max(latest, Date.parse(notification.createdAt)), 0);
  return Math.max(watermark ?? now - NOTIFY_CATCH_UP_MS, newest);
}
