import { create } from "zustand";
import { persist } from "zustand/middleware";

type ConnectorReviewStore = {
  waiting: boolean;
  reviewed: Record<string, string[]>;
  signedIn: () => void;
  finish: (account: string, connectors: readonly string[]) => void;
};

export const useConnectorReviewStore = create<ConnectorReviewStore>()(persist((set) => ({
  waiting: false,
  reviewed: {},
  signedIn: () => set({ waiting: true }),
  finish: (account, connectors) => set((state) => ({
    waiting: false,
    reviewed: { ...state.reviewed, [account]: [...new Set([...(state.reviewed[account] ?? []), ...connectors])] },
  })),
}), { name: "openwork.connector-review.v1" }));
