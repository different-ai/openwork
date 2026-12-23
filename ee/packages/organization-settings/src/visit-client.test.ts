import assert from "node:assert/strict"
import test from "node:test"
import { onlineManager, QueryClient } from "@tanstack/react-query"
import { createVisitClient, requireOnlineWrite } from "./visit-client"

test("organization writes are rejected offline and never replay on reconnect", { timeout: 2000 }, async () => {
  const app = new QueryClient()
  const client = createVisitClient(app, "one:")
  const online = onlineManager.isOnline()
  let writes = 0
  try {
    onlineManager.setOnline(false)
    assert.throws(requireOnlineWrite, /offline/i)
    const mutation = client.getMutationCache().build(client, {
      mutationFn: async () => { writes++ },
    })
    await assert.rejects(mutation.execute(undefined), /offline/i)
    assert.equal(mutation.state.isPaused, false)
    onlineManager.setOnline(true)
    await app.resumePausedMutations()
    await client.resumePausedMutations()
    assert.equal(writes, 0)
  } finally {
    onlineManager.setOnline(online)
    client.getMutationCache().clear()
  }
})

test("online writes keep their invalidations and their state belongs only to the visit", async () => {
  const app = new QueryClient()
  const client = createVisitClient(app, "one:")
  const key = ["members"]
  client.setQueryData(key, 1)
  const mutation = client.getMutationCache().build(client, {
    mutationFn: async () => 2,
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  })
  assert.equal(await mutation.execute(undefined), 2)
  assert.equal(client.getQueryState(key)?.isInvalidated, true)
  assert.equal(app.getMutationCache().getAll().length, 0)
  assert.equal(client.getMutationCache().getAll().length, 1)
  client.clear()
})
