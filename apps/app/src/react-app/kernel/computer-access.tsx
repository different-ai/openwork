import { createContext, useContext, useMemo, type ReactNode } from "react"

export type AllowComputerAccess = (computerId: string, folder: string) => Promise<void>

const ComputerAccessContext = createContext<{ allow: AllowComputerAccess | null } | null>(null)

export function ComputerAccessProvider({ allow, children }: { allow: AllowComputerAccess | null; children: ReactNode }): ReactNode {
  const value = useMemo(() => ({ allow }), [allow])
  return <ComputerAccessContext.Provider value={value}>{children}</ComputerAccessContext.Provider>
}

export function useAllowComputerAccess(): AllowComputerAccess | null {
  return useContext(ComputerAccessContext)?.allow ?? null
}
