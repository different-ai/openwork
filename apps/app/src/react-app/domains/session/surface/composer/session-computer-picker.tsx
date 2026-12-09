import { ComputerPicker } from "./computer-picker";
import type { SessionComputerTarget } from "./use-session-computer";

export function SessionComputerPicker({ target }: { target: SessionComputerTarget }) {
  if (!target.visible) return null;
  return (
    <ComputerPicker
      computers={target.computers}
      selectedId={target.selectedId}
      onSelect={target.select}
      loading={target.loading}
      error={target.error}
      onRetry={target.refresh}
      pending={target.pending}
      lockedReason={target.lockedReason}
      onOpenChange={(open) => { if (open) target.refresh(); }}
    />
  );
}
