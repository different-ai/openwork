import { persistentApproval, persistentGatewayRoute } from "@openwork-ee/den-db/persistent-approval"
import { db } from "./db.js"
import { env } from "./env.js"
import type { PersistentAuthorization } from "./persistent-responses.js"

export async function authorizePersistent(input: PersistentAuthorization): Promise<boolean> {
  const approved = await persistentApproval(db, env.features, input)
  return approved?.pin === [input.pin.id, input.pin.revision, input.pin.digest].join(":")
    && await persistentGatewayRoute(input, approved.modelRoute)
}
