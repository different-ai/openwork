import { useSyncExternalStore } from "react";

const recordings = new Set<object>();
const listeners = new Set<() => void>();
const read = () => recordings.size > 0;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function reportRecordingActivity(owner: object, active: boolean) {
  const before = read();
  if (active) recordings.add(owner);
  else recordings.delete(owner);
  if (before !== read()) for (const listener of listeners) listener();
}

export function useRecordingActivity() {
  return useSyncExternalStore(subscribe, read, () => false);
}
