import { createContext } from "react";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";

export const InstalledBehavior = createContext<(PersistentModel & { current(): boolean }) | undefined>(undefined);
