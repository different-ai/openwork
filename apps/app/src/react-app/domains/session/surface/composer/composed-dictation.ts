import { useId } from "react";
import { startOnce } from "@openwork/ui/modules";
import { useNativeDictation } from "@openwork/ui/react";
import { toast } from "@/components/ui/sonner";
import { useSourceUI } from "@/react-app/kernel/modules/composition";

export function useComposedDictation(options: Parameters<typeof useNativeDictation>[0]) {
  const ui = useSourceUI();
  const id = useId();
  const native = useNativeDictation({
    ...options,
    scope: ui ? JSON.stringify([options.scope, ui.instance]) : options.scope,
    onActivity: active => ui?.report(id, active),
  });
  if (!ui) return native;
  function start(fn: (maxSeconds?: number) => void) {
    if (!ui?.current() || !options.enabled || !native.available || native.busy || ui.resolved.report.state.recording) return;
    const action = ui.resolved.microphone.action;
    if (!action) return fn();
    try {
      startOnce(action, seconds => {
        if (seconds && !native.managedAvailable) {
          toast.error("Select a service that supports timed recording.");
          return;
        }
        fn(seconds);
      }, message => window.confirm(message));
    }
    catch { toast.error("The microphone action failed. Review your app to restore dictation."); }
  }
  return {
    ...native,
    async toggle() {
      if (native.state !== "idle") return native.toggle();
      let result: Promise<void> | undefined;
      start(seconds => { result = native.toggle(seconds); });
      return result;
    },
    startHold(holdId: number) {
      let started = false;
      start(seconds => { started = native.startHold(holdId, seconds); });
      return started;
    },
  };
}
