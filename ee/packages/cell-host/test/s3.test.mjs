import assert from "node:assert/strict"
import test from "node:test"
import { createBucketClient, parseBucket } from "../src/s3.mjs"

const env = { AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture-secret", AWS_SESSION_TOKEN: "fixture-token" }

test("read-only bucket inspector signs both list pages, encodes the token and ignores other folders", async () => {
  const ids = ["f".repeat(64), "a".repeat(64)]
  let pages = 0
  const client = createBucketClient({ bucket: "s3://my-bucket/fleet", env, request: async (url, init) => {
    assert.equal(init.method, "GET")
    assert.match(init.headers.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[a-f0-9]{64}$/)
    assert.equal(url.pathname, "/my-bucket")
    const prefix = url.searchParams.get("prefix")
    assert.match(prefix, /^fleet\/v1\/do\/[\w-]{22}\/$/)
    if (pages) assert.equal(url.searchParams.get("continuation-token"), "a&b+=")
    const more = pages === 0
    const folder = `<CommonPrefixes><Prefix>${encodeURIComponent(prefix + ids[pages++] + "/")}</Prefix></CommonPrefixes>`
    return new Response(`<ListBucketResult>${folder}<IsTruncated>${more}</IsTruncated>${more ? "<NextContinuationToken>a&amp;b+=</NextContinuationToken>" : ""}</ListBucketResult>`)
  } })
  assert.deepEqual(await client.cells("ns"), [...ids].sort())
  assert.equal(pages, 2)
})

test("one pruned lease does not hide live or expired nodes", async () => {
  const ids = ["0", "1", "2"].map(c => c.repeat(32))
  const expires = Date.now() + 60000
  const client = createBucketClient({ bucket: "s3://test", env, request: async (url, init) => {
    assert.equal(init.method, "GET")
    if (url.search) return new Response(`<ListBucketResult>${ids.map(id => `<Contents><Key>v1/nodes/${id}.json</Key></Contents>`).join("")}</ListBucketResult>`)
    const id = url.pathname.split("/").pop().slice(0, -5)
    if (id === ids[0]) return new Response(null, { status: 404 })
    return Response.json({ node: id, address: "host:1", expires_ms: id === ids[1] ? expires : 1, draining: id === ids[2] })
  } })
  assert.deepEqual(await client.nodes(), [
    { id: ids[1], address: "host:1", expires, draining: false, fresh: true },
    { id: ids[2], address: "host:1", expires: 1, draining: true, fresh: false },
  ])
})

test("reject credentials in bucket URLs and invalid bucket-relative prefixes", () => {
  for (const s of ["gs://other", "s3://id:secret@bucket", "s3://bucket/../wrong", "s3://bucket/key?query"]) assert.throws(() => parseBucket(s))
  assert.throws(() => createBucketClient({ bucket: "s3://bucket", endpoint: "https://user@example.test", env }), /without credentials/)
})
