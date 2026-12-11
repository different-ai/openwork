import assert from "node:assert/strict"
import { test } from "node:test"
import { compareVersions } from "@openwork/managed-deployments/lifecycle"
import { awsRelease, gcpRelease, releaseReadiness } from "../src/managed-deployments/config.js"

const stableVersion = "0.18.77"
const isolatedVersion = "0.18.77-iso.1"

const providers = {
  aws: {
    templateUrl: "https://release-fixtures.s3.us-east-1.amazonaws.com/template.yaml?versionId=template-v1",
    bundleUrl: "https://release-fixtures.s3.us-east-1.amazonaws.com/bundle.tar.gz?versionId=bundle-v1",
    readRelease: awsRelease,
  },
  gcp: {
    templateUrl: "https://storage.googleapis.com/release-fixtures/template.yaml?generation=1001",
    bundleUrl: "https://storage.googleapis.com/release-fixtures/bundle.tar.gz?generation=1002",
    readRelease: gcpRelease,
  },
}

for (const provider of ["aws", "gcp"] as const) {
  const { templateUrl, bundleUrl, readRelease } = providers[provider]
  const bundleSha256 = "a".repeat(64)
  const prefix = `DEN_MANAGED_DEPLOYMENT_${provider.toUpperCase()}`
  const releaseField = `${prefix}_RELEASE`
  const origin = { DEN_API_PUBLIC_URL: "https://api.example.test" }
  const atomicRelease = (version: string) => JSON.stringify({ version, templateUrl, bundleUrl, bundleSha256 })

  test(`${provider} atomic provider-wide release accepts stable and rejects isolated versions`, () => {
    assert.deepEqual(releaseReadiness(provider, { ...origin, [releaseField]: atomicRelease(stableVersion) }), {
      provider,
      available: true,
      version: stableVersion,
      reason: "ready",
      missingFields: [],
    })
    assert.deepEqual(releaseReadiness(provider, { ...origin, [releaseField]: atomicRelease(isolatedVersion) }), {
      provider,
      available: false,
      version: null,
      reason: "invalid_configuration",
      missingFields: [releaseField],
    })
  })

  test(`${provider} uses valid legacy release fields only when the atomic variable is absent, not when it is invalid`, () => {
    const legacyVersion = "0.18.76"
    const legacy = {
      ...origin,
      [`${prefix}_VERSION`]: legacyVersion,
      [`${prefix}_TEMPLATE_URL`]: templateUrl,
      [`${prefix}_BUNDLE_URL`]: bundleUrl,
      [`${prefix}_BUNDLE_SHA256`]: bundleSha256,
    }
    assert.equal(releaseReadiness(provider, legacy).version, legacyVersion)
    assert.equal(readRelease(legacy)?.version, legacyVersion)

    const invalidAtomic = { ...legacy, [releaseField]: atomicRelease(isolatedVersion) }
    const readiness = releaseReadiness(provider, invalidAtomic)
    assert.equal(readiness.available, false)
    assert.equal(readiness.reason, "invalid_configuration")
    assert.equal(readRelease(invalidAtomic), null)
  })
}

test("isolated versions sort numerically between the preceding stable and their matching stable", () => {
  const ordered = ["0.18.76", isolatedVersion, "0.18.77-iso.2", "0.18.77-iso.10", stableVersion, "0.18.78"]
  for (let i = 1; i < ordered.length; i += 1) {
    const left = ordered[i - 1]
    const right = ordered[i]
    assert.ok((compareVersions(left, right) ?? 0) < 0, `${left} should sort below ${right}`)
  }
})

test("an isolated deployment can update to its matching stable but not the preceding stable", () => {
  assert.ok((compareVersions(isolatedVersion, stableVersion) ?? 0) < 0)
  assert.ok((compareVersions(isolatedVersion, "0.18.76") ?? 0) > 0)
})

test("isolated versions with build metadata are unparseable", () => {
  assert.equal(compareVersions(`${isolatedVersion}+abc`, stableVersion), null)
})
