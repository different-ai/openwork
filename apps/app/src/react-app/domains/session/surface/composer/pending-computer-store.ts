import { create } from "zustand";

type PendingComputerStore = {
  choices: Record<string, string>;
  choose(draftKey: string, computerId: string): void;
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
