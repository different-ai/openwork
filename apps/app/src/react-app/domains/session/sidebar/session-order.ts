import type { SidebarSessionItem } from "../../../../app/types";
import { sessionLastActivityAt } from "./session-activity";

const EMPTY_WORKED_AT: Readonly<Record<string, number>> = {};

export function getSessionOrder(
  sessions: SidebarSessionItem[],
  savedIds: string[],
  workedAtById: Readonly<Record<string, number>> = EMPTY_WORKED_AT,
): string[] {
  const saved = new Set(savedIds);
  const activityAt = (session: SidebarSessionItem) => sessionLastActivityAt(session, workedAtById[session.id]);
  const arrivals = sessions.filter(session => !saved.has(session.id)).sort((left, right) =>
    activityAt(right) - activityAt(left) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return [...new Set([
    ...arrivals.filter(session => activityAt(session) > 0).map(session => session.id),
    ...saved,
    ...arrivals.filter(session => activityAt(session) <= 0).map(session => session.id),
  ])];
}

export function moveSessionInOrder(order: string[], sourceId: string, targetId: string, after: boolean): string[] {
  if (sourceId === targetId || !order.includes(sourceId) || !order.includes(targetId)) return order;
  const next = order.filter(id => id !== sourceId);
  next.splice(next.indexOf(targetId) + (after ? 1 : 0), 0, sourceId);
  return next;
}
