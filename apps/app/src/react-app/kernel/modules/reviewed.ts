import type { Release } from "@openwork/ui/modules"

type Catalog = Omit<Release, "digest">
export type ReviewedApps = ((appId?: string) => Promise<Catalog>) & { catalog?: Catalog }
const reviewed: ReviewedApps | null = null
export default reviewed
