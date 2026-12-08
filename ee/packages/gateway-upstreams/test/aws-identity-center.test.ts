import assert from "node:assert/strict"
import { test } from "node:test"
import { AwsSsoError, startAwsSsoDeviceAuthorization } from "@openwork-ee/gateway-upstreams/aws-identity-center"

const authorization = { deviceCode: "fixture-device-code", userCode: "ABCD-EFGH", expiresIn: 600, interval: 5 }
const legacyUri = "https://device.sso.us-west-2.amazonaws.com/"
const startUrl = "https://d-0000000000.awsapps.com/start"
const portalRoute = `#/device?user_code=${authorization.userCode}`
const portalUri = `${startUrl}/${portalRoute}`

function authorize(links: { verificationUri: string; verificationUriComplete?: string }) {
  return startAwsSsoDeviceAuthorization({
    region: "us-west-2",
    client: { clientId: "fixture-client-id", clientSecret: "fixture-client-secret", clientSecretExpiresAt: 1 },
    startUrl,
    fetchImpl: async () => Response.json({ ...authorization, ...links }),
  })
}

test("accepts an AWS access-portal device link as the required verification URI", async () => {
  assert.deepEqual(await authorize({ verificationUri: portalUri }), {
    ...authorization,
    verificationUri: portalUri,
    verificationUriComplete: portalUri,
  })
})

test("preserves the complete AWS access-portal device link alongside a legacy verification URI", async () => {
  const result = await authorize({ verificationUri: legacyUri, verificationUriComplete: portalUri })
  assert.equal(result.verificationUri, legacyUri)
  assert.equal(result.verificationUriComplete, portalUri)
})

test("keeps legacy fragment-free device links with and without a complete URI", async () => {
  const verificationUriComplete = `${legacyUri}?user_code=${authorization.userCode}`
  const legacy = await authorize({ verificationUri: legacyUri, verificationUriComplete })
  assert.equal(legacy.verificationUri, legacyUri)
  assert.equal(legacy.verificationUriComplete, verificationUriComplete)
  assert.equal((await authorize({ verificationUri: legacyUri })).verificationUriComplete, legacyUri)
})

for (const [description, url] of [
  ["a non-AWS device link", `https://signin.example.test/start/${portalRoute}`],
  ["a different access-portal page", `${startUrl}/#/home`],
  ["a device fragment on the legacy host", `${legacyUri}${portalRoute}`],
] as const) {
  test(`rejects ${description} as the required verification URI`, async () => {
    await assert.rejects(
      authorize({ verificationUri: url, verificationUriComplete: legacyUri }),
      (error: unknown) => error instanceof AwsSsoError && error.code === "aws_sso_invalid_response",
    )
  })

  test(`falls back to the verified base URI instead of ${description}`, async () => {
    const result = await authorize({ verificationUri: legacyUri, verificationUriComplete: url })
    assert.equal(result.verificationUriComplete, legacyUri)
  })
}
