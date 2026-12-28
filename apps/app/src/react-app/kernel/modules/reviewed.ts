import type { Release } from "@openwork/ui/modules"

const reviewed: (() => Promise<Omit<Release, "digest">>) | null = null
export default reviewed
