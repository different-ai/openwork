import assert from "node:assert/strict"
import dns from "node:dns/promises"
import https from "node:https"
import { PassThrough } from "node:stream"
import test from "node:test"
import { extensionDigest, sha256, verifyExtensionRelease } from "#extension-schema"
import { downloadRelease, releaseURL } from "../src/extension-https.ts"
import { isRecord } from "../src/json.ts"
import { ORG, harness } from "./harness.ts"

const source = "https://extensions.example.test:8443/ui/release.json"
const revision = "b".repeat(40)
const hosted = "git+https://git.example.test/group/nested/notes.git#" + revision + ":build/release.json"
const github = "git+https://github.com/example/notes.git#" + revision + ":build/release.json"
const address = { address: "93.184.216.34", family: 4 }

test("Git releases resolve immutable files without invoking Git or accepting redirects, credentials or path traversal", () => {
  assert.equal(releaseURL(source).href, source)
  assert.equal(releaseURL(github).href, "https://raw.githubusercontent.com/example/notes/" + revision + "/build/release.json")
  assert.equal(releaseURL(hosted).href, "https://git.example.test/group/nested/notes/-/raw/" + revision + "/build/release.json")
  for (const invalid of ["file:///notes", "git://github.com/a/b", "http://example.test/a", "https://127.1/a",
    "https://[::ffff:7f00:1]/a", "https://local/a", "https://api.localhost/a", "https://api.test/a\\b", "https://api.test/../release",
    "https://name:pass@api.test/release", source + "?token=secret", source + "#mutable", github.replace(revision, "main"),
    github.replace("build/", "../"), github.replace("build/", "%2e%2e/"), github.replace("notes.git", "...git"),
    github.replace(".git", ""), github.replace("build/", "/"), github.replace(revision, revision + "\n")]) {
    assert.throws(() => releaseURL(invalid), /HTTPS/)
  }
})

test("DNS pinning rejects every non-public or mixed answer before opening a connection", async context => {
  let selected = "127.0.0.1"
  context.mock.method(dns, "lookup", async () => [address, { address: selected, family: selected.includes(":") ? 6 : 4 }])
  const connections = context.mock.method(https, "get", () => { throw new Error("Unexpected connection") })
  for (selected of ["0.0.0.0", "10.1.2.3", "127.0.0.1", "169.254.169.254", "192.168.3.1", "172.16.1.1", "168.63.129.16",
    "100.64.0.1", "224.10.1.2", "::1", "fc00::2", "fe80::1", "::ffff:127.0.0.1", "2001:db8::2", "2002:7f00::1", "64:ff9b::1"]) {
    await assert.rejects(downloadRelease(source), /public HTTPS/)
  }
  assert.equal(connections.mock.callCount(), 0)
})

test("the source transport connects once with pinned TLS identity and receives no Den credentials", async context => {
  const code = "throw new Error('review must not evaluate client code')"
  const release = await verifyExtensionRelease({
    format: 1, id: "extension", name: "Example", version: "1.0.0", permissions: [], requiredPermissions: [],
    client: { abi: 1, sha256: await sha256(code), code },
  })
  const digest = await extensionDigest(release)
  const responses: { code: number, body: Buffer, headers?: Record<string, string> }[] = [
    { code: 200, body: Buffer.from(JSON.stringify(release)) },
    { code: 200, body: Buffer.from(JSON.stringify(release)) },
    { code: 302, body: Buffer.alloc(0), headers: { location: "https://other.example.test/" } },
    { code: 200, body: Buffer.alloc(1_048_577) },
    { code: 200, body: Buffer.from([0xff]) },
    { code: 200, body: Buffer.alloc(1), headers: { "content-encoding": "gzip" } },
    { code: 404, body: Buffer.from("unavailable") },
  ]
  const lookups = context.mock.method(dns, "lookup", async () => [address])
  const requests: unknown[] = []
  context.mock.method(https, "get", (options: unknown, handle: (stream: PassThrough) => void) => {
    requests.push(options)
    const reply = responses.shift()
    if (!reply) throw new Error("Unexpected connection")
    const response = Object.assign(new PassThrough(), { complete: true, statusCode: reply.code, headers: reply.headers ?? {} })
    handle(response)
    response.end(reply.body)
    return new PassThrough()
  })
  const cli = harness({
    env: { OPENWORK_API_TOKEN: "synthetic-account" },
    routes: call => {
      if (call.path === "/v1/org/extensions/source") {
        return { body: { organizationId: ORG.id, userId: "user", memberId: "member", installations: [] } }
      }
      if (call.path === "/v1/org/extensions") return { body: { revision: 1 } }
    },
  })
  assert.equal(await cli.run("extensions", "install", source, "--approve", digest, "--org", ORG.id, "--none"), 0, cli.err.join(""))
  assert.equal(lookups.mock.callCount(), 1)
  assert.equal(requests.length, 1)
  assert.ok(isRecord(requests[0]))
  const { signal, ...direct } = requests[0]
  assert.ok(signal instanceof AbortSignal)
  assert.deepEqual(direct, {
    hostname: address.address, servername: "extensions.example.test", port: "8443", path: "/ui/release.json",
    agent: false, rejectUnauthorized: true,
    headers: { host: "extensions.example.test:8443", accept: "application/json", "accept-encoding": "identity" },
  })
  assert.equal(await cli.run("extensions", "review", hosted, "--json"), 0, cli.err.join(""))
  assert.equal(JSON.parse(cli.out.at(-1) ?? "").digest, digest)
  assert.equal(lookups.mock.callCount(), 2)
  assert.ok(isRecord(requests[1]))
  const { signal: hostedSignal, ...git } = requests[1]
  assert.ok(hostedSignal instanceof AbortSignal)
  assert.deepEqual(git, {
    hostname: address.address, servername: "git.example.test", port: 443,
    path: "/group/nested/notes/-/raw/" + revision + "/build/release.json", agent: false, rejectUnauthorized: true,
    headers: { host: "git.example.test", accept: "application/json", "accept-encoding": "identity" },
  })
  assert.equal(cli.started.length, 0)
  assert.equal(cli.sent("PUT", "/v1/org/extensions")[0]?.headers.get("authorization"), "Bearer synthetic-account")
  for (let i = 0; i < 5; i++) await assert.rejects(downloadRelease(source), /without redirects/)
  assert.equal(requests.length, 7)
  assert.equal(responses.length, 0)
})
