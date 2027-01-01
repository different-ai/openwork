import { nativePersistentApproval, persistentApproval, persistentGatewayRoute } from "@openwork-ee/den-db/persistent-approval"
import { db } from "./db.js"
import { env } from "./env.js"
import type { PersistentAuthorization } from "./persistent-responses.js"

export async function authorizePersistent(input: PersistentAuthorization): Promise<boolean> {
  const pin = [input.pin.id, input.pin.revision, input.pin.digest].join(":")
  if (input.pin.id === "gateway-native") {
    return (await nativePersistentApproval(db, input, input))?.pin === pin
  }
  const approved = await persistentApproval(db, env.features, input)
  return approved?.pin === pin
    && await persistentGatewayRoute(input, approved.modelRoute)
}
