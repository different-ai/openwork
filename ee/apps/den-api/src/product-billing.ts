import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { OrgProductCheckoutTable as Checkout } from "@openwork-ee/den-db/schema"
import { db } from "./db.js"
import { withPrimaryReads } from "./read-routing.js"

export type ProductCheckout = typeof Checkout.$inferSelect
export type BillingProduct = ProductCheckout["product"]
type OrgId = ProductCheckout["organizationId"]
type CheckoutUpdate = Partial<Omit<ProductCheckout, "organizationId" | "product" | "leaseOwner" | "leaseUntil">>

export class CheckoutPendingError extends Error {
  constructor() {
    super("checkout_pending")
  }
}

function scope(organizationId: OrgId, product: BillingProduct) {
  return and(eq(Checkout.organizationId, organizationId), eq(Checkout.product, product))
}

export function currentCheckouts(organizationId: OrgId) {
  return db.$primary.select().from(Checkout).where(eq(Checkout.organizationId, organizationId))
}

export type ProductBilling = {
  current: ProductCheckout
  save: (change: CheckoutUpdate) => Promise<void>
}

export async function withProductBilling<T>(
  organizationId: OrgId,
  product: BillingProduct,
  work: (billing: ProductBilling) => Promise<T>,
): Promise<T> {
  const owner = randomUUID()
  const where = scope(organizationId, product)
  const owned = and(where, eq(Checkout.leaseOwner, owner))
  const leaseUntil = sql`date_add(current_timestamp(3), interval 2 minute)`
  const available = sql`${Checkout.leaseUntil} is null or ${Checkout.leaseUntil} <= current_timestamp(3)`
  const deadline = Date.now() + 8_000
  for (let backoff = 20; ; backoff = Math.min(backoff * 2, 500)) {
    await db.insert(Checkout).values({ organizationId, product, leaseOwner: owner, leaseUntil })
      .onDuplicateKeyUpdate({ set: {
        leaseOwner: sql`if(${available}, ${owner}, ${Checkout.leaseOwner})`,
        leaseUntil: sql`if(${available}, ${leaseUntil}, ${Checkout.leaseUntil})`,
      } })
    const [current] = await db.$primary.select().from(Checkout).where(owned).limit(1)
    if (current) {
      try {
        return await withPrimaryReads(() => work({
          current,
          save: async change => {
            await db.update(Checkout).set({ ...change, leaseUntil }).where(owned)
            const [saved] = await db.$primary.select().from(Checkout).where(owned).limit(1)
            if (!saved) throw new CheckoutPendingError()
            Object.assign(current, saved)
          },
        }))
      } finally {
        await db.update(Checkout).set({ leaseOwner: null, leaseUntil: null }).where(owned)
      }
    }
    if (Date.now() >= deadline) throw new CheckoutPendingError()
    await delay(backoff)
  }
}
