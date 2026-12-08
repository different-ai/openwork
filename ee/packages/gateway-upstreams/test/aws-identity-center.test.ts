import assert from "node:assert/strict"
import { test } from "node:test"
import { AwsSsoError, startAwsSsoDeviceAuthorization, type AwsSsoDeviceAuthorizationRejection } from "@openwork-ee/gateway-upstreams/aws-identity-center"

const authorization = { deviceCode: "fixture-device-code", userCode: "ABCD-EFGH", expiresIn: 600, interval: 5 }
const client = { clientId: "fixture-client-id", clientSecret: "fixture-client-secret", clientSecretExpiresAt: 1 }
const legacyUri = "https://device.sso.us-west-2.amazonaws.com/"
const startUrl = "https://d-0000000000.awsapps.com/start"
const portalRoute = `#/device?user_code=${authorization.userCode}`
const portalUri = `${startUrl}/${portalRoute}`
const invalidResponse = (error: unknown) => error instanceof AwsSsoError && error.code === "aws_sso_invalid_response"

function startDevice(body: unknown, onRejected?: (diagnostic: AwsSsoDeviceAuthorizationRejection) => void) {
  return startAwsSsoDeviceAuthorization({ region: "us-west-2", client, startUrl, fetchImpl: async () => Response.json(body), onRejected })
}

for (const [description, url] of [
  ["the portal device route without a code", `${startUrl}/#/device`],
  ["the portal device route with a code", portalUri],
  ["the portal start path without a trailing slash", `${startUrl}#/device`],
  ["a multilevel portal hostname", "https://login.team.awsapps.com/some/path?display=compact#/home"],
  ["a regional app.aws portal hostname", "https://ssoins-fixture.portal.us-west-2.app.aws/sign-in#/device"],
  ["the regional AWS device hostname with a fragment", `${legacyUri}${portalRoute}`],
  ["a GovCloud device hostname", "https://device.sso.us-gov-west-1.amazonaws.com/activate#/device"],
  ["a China device hostname", "https://device.sso.cn-northwest-1.amazonaws.com.cn/verify#/device"],
  ["a China portal hostname", "https://login.awsapps.cn/start/#/device"],
  ["the aws.amazon.com hostname", "https://aws.amazon.com:443/activate#/device"],
  ["an allowlisted apex hostname", "https://awsapps.com/start/#/device"],
  ["the dual-stack AWS device hostname", "https://device.sso.us-west-2.api.aws/"],
  ["a regional AWS sign-in hostname", "https://us-east-1.signin.aws/platform/device?user_code=ABCD-EFGH"],
] as const) {
  test(`accepts ${description} as the base verification URI`, async () => {
    assert.deepEqual(await startDevice({ ...authorization, verificationUri: url }), {
      ...authorization, verificationUri: url, verificationUriComplete: url,
    })
  })
}

test("preserves the complete AWS access-portal device link alongside a legacy verification URI", async () => {
  const result = await startDevice({ ...authorization, verificationUri: legacyUri, verificationUriComplete: portalUri })
  assert.equal(result.verificationUri, legacyUri)
  assert.equal(result.verificationUriComplete, portalUri)
})

test("keeps legacy fragment-free device links with and without a complete URI", async () => {
  const verificationUriComplete = `${legacyUri}?user_code=${authorization.userCode}`
  const legacy = await startDevice({ ...authorization, verificationUri: legacyUri, verificationUriComplete })
  assert.equal(legacy.verificationUri, legacyUri)
  assert.equal(legacy.verificationUriComplete, verificationUriComplete)
  assert.equal((await startDevice({ ...authorization, verificationUri: legacyUri })).verificationUriComplete, legacyUri)
})

for (const [description, url] of [
  ["a non-AWS hostname", "https://signin.example.test/start/#/device"],
  ["an AWS-looking prefix on a non-AWS hostname", "https://awsapps.com.evil.com/start/#/device"],
  ["a lookalike without a label boundary", "https://evilawsapps.com/start/#/device"],
  ["a lookalike China hostname", "https://login.amazonaws.com.cn.evil.com/start/#/device"],
  ["a lookalike app.aws hostname", "https://portal.notapp.aws/start/#/device"],
  ["a lookalike signin.aws hostname", "https://us-east-1.notsignin.aws/platform/device"],
  ["a lookalike api.aws hostname", "https://device.sso.notapi.aws/"],
  ["the broader amazon.com domain", "https://www.amazon.com/start/#/device"],
  ["a non-HTTPS URL", "http://login.awsapps.com/start/#/device"],
  ["credentials in the URL", "https://account:password@login.awsapps.com/start/#/device"],
  ["a non-default port", "https://login.awsapps.com:8443/start/#/device"],
  ["an unparseable URL", "not a URL"],
] as const) {
  test(`rejects ${description} as the required verification URI`, async () => {
    await assert.rejects(startDevice({ ...authorization, verificationUri: url, verificationUriComplete: legacyUri }), invalidResponse)
  })

  test(`falls back without a rejection diagnostic when the complete URI has ${description}`, async () => {
    const diagnostics: AwsSsoDeviceAuthorizationRejection[] = []
    const result = await startDevice({ ...authorization, verificationUri: legacyUri, verificationUriComplete: url }, (diagnostic) => diagnostics.push(diagnostic))
    assert.equal(result.verificationUriComplete, legacyUri)
    assert.deepEqual(diagnostics, [])
  })
}

test("reports just the rejected field and redacted URL parts once", async () => {
  const diagnostics: AwsSsoDeviceAuthorizationRejection[] = []
  const encodedUserCode = `%41${authorization.userCode.slice(1)}`
  const verificationUri = `https://login:password@${authorization.userCode}.awsapps.com:8443/path/${encodedUserCode}/${authorization.deviceCode}?private=ignored#/device/${client.clientSecret}?user_code=unmatched-fixture`
  await assert.rejects(startDevice({ ...authorization, verificationUri }, (diagnostic) => diagnostics.push(diagnostic)), invalidResponse)
  assert.deepEqual(diagnostics, [{
    field: "verificationUri",
    scheme: "https:",
    host: "<code>.awsapps.com:8443",
    path: "/path/<code>/<code>",
    fragment: "#/device/<code>?user_code=<code>",
  }])
})

for (const [field, body] of [
  ["body", null],
  ["deviceCode", { ...authorization, deviceCode: null, verificationUri: legacyUri }],
  ["userCode", { ...authorization, userCode: "invalid format", verificationUri: legacyUri }],
  ["verificationUri", { ...authorization, verificationUri: "not a URL" }],
  ["expiresIn", { ...authorization, expiresIn: 0, verificationUri: legacyUri }],
] as const) {
  test(`reports only the failed field when ${field} is invalid`, async () => {
    const diagnostics: AwsSsoDeviceAuthorizationRejection[] = []
    await assert.rejects(startDevice(body, (diagnostic) => diagnostics.push(diagnostic)), invalidResponse)
    assert.deepEqual(diagnostics, [{ field }])
  })
}
