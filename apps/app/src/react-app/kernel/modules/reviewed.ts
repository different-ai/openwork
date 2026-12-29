import type { Release } from "@openwork/ui/modules"

type Catalog = Omit<Release, "digest">
type Call = (source: string, operation: string, input: unknown, signal?: AbortSignal, requestId?: string) => Promise<unknown>
export type ReviewedApps = ((appId?: string, call?: Call, signal?: AbortSignal) => Promise<Catalog>) & { catalog?: Catalog; rpc?: true }
const reviewed: ReviewedApps | null = null
export default reviewed
