import { createContext } from "react";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";

type Approval = PersistentModel & { current(): boolean };
export const InstalledBehavior = createContext<Approval | undefined>(undefined);
export const InstalledBehaviors = createContext<readonly Approval[]>([]);
