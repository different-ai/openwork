import { useSyncExternalStore } from "react";

const ACTIVITY_CLOCK_MS = 5 * 60 * 1000;

type SessionTimes = {
  id: string;
  time?: {
    created?: number | null;
    updated?: number | null;
    busy?: number | null;
    idle?: number | null;
    archived?: number | null;
  };
};

const toMs = (raw: number) => raw > 0 && raw < 1_000_000_000_000 ? raw * 1000 : raw;
const turnTimeMs = (raw: number | null | undefined) =>
  typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? toMs(raw) : 0;

export function sessionActivityAt(session: SessionTimes): number {
  const { time } = session;
  const busy = turnTimeMs(time?.busy);
  const idle = turnTimeMs(time?.idle);
  if (busy > 0 || idle > 0) return Math.max(toMs(time?.created ?? 0), busy, idle);
  return toMs(time?.updated ?? time?.created ?? 0);
}

export function sessionLastActivityAt(session: SessionTimes, workedAt: number | undefined): number {
  return Math.max(sessionActivityAt(session), workedAt ?? 0);
}

export function sessionCreatedAt(session: SessionTimes): number {
  return toMs(session.time?.created ?? session.time?.updated ?? 0);
}

let activityNow = Date.now();
const activityClockListeners = new Set<() => void>();
let activityClockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeActivityClock(listener: () => void) {
  activityClockListeners.add(listener);
  if (!activityClockTimer) {
    activityNow = Date.now();
    activityClockTimer = setInterval(() => {
      activityNow = Date.now();
      for (const notify of activityClockListeners) notify();
    }, ACTIVITY_CLOCK_MS);
  }
  return () => {
    activityClockListeners.delete(listener);
    if (activityClockListeners.size === 0 && activityClockTimer) {
      clearInterval(activityClockTimer);
      activityClockTimer = null;
    }
  };
}

export function useActivityNow(): number {
  return useSyncExternalStore(subscribeActivityClock, () => activityNow, () => activityNow);
}
