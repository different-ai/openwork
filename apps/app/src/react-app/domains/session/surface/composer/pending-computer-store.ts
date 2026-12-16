import { create } from "zustand";

export type CloudDraftComputer = { scope: string; computerId: string | null; label: string; automatic?: true };
type DraftComputer = string | CloudDraftComputer;

type PendingComputerStore = {
  choices: Record<string, DraftComputer>;
  choose(draftKey: string, computerId: DraftComputer): void;
  clear(draftKey: string): void;
};

export const usePendingComputerStore = create<PendingComputerStore>((set) => ({
  choices: {},
  choose: (draftKey, computerId) => set(({ choices }) => ({
    choices: { ...choices, [draftKey]: computerId },
  })),
  clear: (draftKey) => set((state) => {
    if (!Object.hasOwn(state.choices, draftKey)) return state;
    const choices = { ...state.choices };
    delete choices[draftKey];
    return { choices };
  }),
}));
