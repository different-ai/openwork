import assert from "node:assert/strict"
import { test } from "node:test"
import {
  FEATURE_CATEGORIES,
  FEATURE_KEYS,
  FEATURES,
  FEATURE_DOCS_BASE_URL,
  featuresByCategory,
  featureDocsUrl,
  featureAvailableOn,
  featureConfigurableOn,
  featureGraduatedOn,
  rolloutCatalogKeys,
  featureKeySchema,
  featureLockEnvName,
  mapFeatures,
  parseFeatureEnvironment,
  resolveFeature,
  resolveFeatures,
  RETIRED_FEATURE_KEYS,
  type FeatureContext,
  type FeatureDefinition,
} from "@openwork/features"

const base: FeatureContext = { deployment: "cloud", locks: {}, rollouts: {}, overrides: {} }
const featureDocs = (feature: FeatureDefinition) => feature.docs

test("OpenWork modules require opt-in and honor member revocation and the kill switch on both deployments", () => {
  for (const deployment of ["cloud", "self_hosted"] as const) {
    const context = { ...base, deployment }
    const enabled = { ...context, overrides: { openworkModules: true } }
    const member = { ...context, memberOverrides: { openworkModules: true } }
    assert.equal(resolveFeatures(context).openworkModules, false)
    assert.equal(resolveFeatures(enabled).openworkModules, true)
    assert.equal(resolveFeatures(member).openworkModules, true)
    assert.equal(resolveFeatures({ ...enabled, memberOverrides: { openworkModules: false } }).openworkModules, false)
    assert.equal(resolveFeatures({ ...member, locks: { openworkModules: false } }).openworkModules, false)
    assert.equal(resolveFeatures({ ...member, rollouts: { openworkModules: { enabled: true, killed: true } } }).openworkModules, false)
  }
})

test("without stored state, every feature follows its deployment availability and registry default", () => {
  for (const deployment of ["cloud", "self_hosted"] as const) {
    for (const key of FEATURE_KEYS) {
      const resolved = resolveFeature(key, { ...base, deployment })
      const available = featureAvailableOn(key, deployment)
      const graduated = featureGraduatedOn(key, deployment)
      if (graduated) assert.ok(available, `${deployment}: ${key} must be supported before graduation`)
      assert.equal(resolved.enabled, graduated || (available && FEATURES[key].default), `${deployment}: ${key}`)
      assert.equal(resolved.source, available ? "everyone" : "unavailable", `${deployment}: ${key}`)
      assert.equal(resolved.overrideApplies, available && !graduated, `${deployment}: ${key}`)
    }
  }
})

test("Cloud graduation ignores stale controls while self-hosted keeps its rollout", () => {
  const graduated = [
    "artifactWindows", "artifactsCli", "automationHourRuntime",
    "bedrockGuardrails", "computers", "conversationMentions", "dictationPushToTalk",
    "endedSandboxNotice", "eventListeners", "gmailThreadRead", "mediaUnderstanding",
    "notify", "officeVisualReview", "onboardingImprovement", "orgSettingsNavigation",
    "pluginAgents", "privateValues", "providerAudience", "remoteDesktopDeviceLogin",
    "remoteSessionLiveSync", "runnerDurableEngine", "slackFileUploads", "slackRichMessages",
    "ssoModelSignIn", "toolInputSearch", "workbotAdminPane", "workbotLitellmMemberModel",
    "workbotSettingsPage",
  ] as const
  assert.deepEqual(FEATURE_KEYS.filter((key) => featureGraduatedOn(key, "cloud")), graduated)
  const optIn = new Set<string>([
    "artifactWindows", "artifactsCli", "conversationMentions",
    "dictationPushToTalk", "eventListeners", "mediaUnderstanding", "notify",
    "officeVisualReview", "onboardingImprovement", "orgSettingsNavigation", "pluginAgents",
    "privateValues", "providerAudience", "runnerDurableEngine", "toolInputSearch",
    "workbotAdminPane", "workbotSettingsPage",
  ])
  for (const key of graduated) {
    const lock = { [featureLockEnvName(key)]: "false" }
    assert.equal(parseFeatureEnvironment({ ...lock, DEN_DEPLOYMENT: "cloud" }).locks[key], undefined)
    assert.equal(parseFeatureEnvironment({ ...lock, DEN_DEPLOYMENT: "self_hosted" }).locks[key], false)
    assert.equal(featureConfigurableOn(key, "cloud"), false)
    assert.equal(rolloutCatalogKeys("cloud").includes(key), false)
    assert.deepEqual(resolveFeature(key, { ...base, locks: { [key]: false }, overrides: { [key]: false },
      memberOverrides: { [key]: false }, rollouts: { [key]: { enabled: false, killed: true } } }), {
      key, enabled: true, everyone: true, killed: false, override: null, lock: null, source: "everyone", overrideApplies: false,
    })
    const local = { ...base, deployment: "self_hosted" } as const
    assert.ok(rolloutCatalogKeys(local.deployment).includes(key))
    assert.equal(resolveFeature(key, local).enabled, !optIn.has(key), key)
    assert.equal(resolveFeature(key, { ...local, rollouts: { [key]: { enabled: false, killed: false } } }).enabled, false, key)
    assert.equal(resolveFeature(key, { ...local, overrides: { [key]: false } }).enabled, false, key)
    assert.equal(resolveFeature(key, { ...local, memberOverrides: { [key]: false } }).enabled, false, key)
    assert.equal(resolveFeature(key, { ...local, locks: { [key]: false }, overrides: { [key]: true } }).enabled, false, key)
    assert.equal(resolveFeature(key, { ...local, memberOverrides: { [key]: true } }).enabled, true)
    assert.equal(resolveFeature(key, { ...local, locks: { [key]: true }, rollouts: { [key]: { enabled: true, killed: true } } }).enabled, false)
  }
})

test("features by category keeps category order and lists every feature once", () => {
  const groups = featuresByCategory()
  assert.deepEqual(groups.map((group) => group.category), Object.keys(FEATURE_CATEGORIES).filter((category) => groups.some((group) => group.category === category)))
  assert.deepEqual(groups.flatMap((group) => group.keys).sort(), [...FEATURE_KEYS].sort())
  assert.ok(groups.every((group) => group.keys.length > 0))
})

test("feature docs resolve to internal docs in the repo or no link", () => {
  for (const key of FEATURE_KEYS) {
    const docs = featureDocs(FEATURES[key])
    if (docs === undefined) {
      assert.equal(featureDocsUrl(key), null)
    } else {
      assert.ok(docs.startsWith("docs/") && !docs.startsWith("docs/../"), key)
      assert.equal(featureDocsUrl(key), `${FEATURE_DOCS_BASE_URL}${docs}`)
    }
  }
})

test("precedence: unavailable, kill switch, lock, override, everyone", () => {
  const key = "browserDemonstrations"
  assert.equal(resolveFeature(key, { ...base, rollouts: { [key]: { enabled: true, killed: false } } }).enabled, true)
  const overridden = resolveFeature(key, { ...base, overrides: { [key]: true } })
  assert.equal(overridden.enabled, true)
  assert.equal(overridden.source, "override")
  assert.equal(resolveFeature(key, { ...base, overrides: { [key]: true }, locks: { [key]: false } }).enabled, false)
  const killed = resolveFeature(key, { ...base, overrides: { [key]: true }, locks: { [key]: true }, rollouts: { [key]: { enabled: true, killed: true } } })
  assert.equal(killed.enabled, false)
  assert.equal(killed.source, "killed")
  assert.equal(killed.overrideApplies, false)
})

test("an organization override can turn a feature off while it is on for everyone", () => {
  const key = "browserDemonstrations"
  const resolved = resolveFeature(key, { ...base, rollouts: { [key]: { enabled: true, killed: false } }, overrides: { [key]: false } })
  assert.equal(resolved.everyone, true)
  assert.equal(resolved.enabled, false)
})

test("mapFeatures and the key schema cover exactly the registry", () => {
  assert.deepEqual(Object.keys(mapFeatures(() => 0)).sort(), [...FEATURE_KEYS].sort())
  for (const key of FEATURE_KEYS) assert.equal(featureKeySchema.parse(key), key)
  assert.equal(featureKeySchema.safeParse("notAFeature").success, false)
  assert.equal(featureKeySchema.safeParse("appMcpServers").success, false)
  for (const key of RETIRED_FEATURE_KEYS) assert.equal(featureKeySchema.safeParse(key).success, false, `${key} is retired`)
  assert.deepEqual(Object.keys(resolveFeatures(base)).sort(), [...FEATURE_KEYS].sort())
})

test("managed deployments stays cloud-only even when every control enables it", () => {
  const selfHosted = resolveFeature("managedDeployments", {
    ...base,
    deployment: "self_hosted",
    locks: { managedDeployments: true },
    overrides: { managedDeployments: true },
    rollouts: { managedDeployments: { enabled: true, killed: false } },
  })
  assert.equal(selfHosted.enabled, false)
  assert.equal(selfHosted.source, "unavailable")
})

test("unfinished rollouts honor explicit overrides and kill switches", () => {
  const parents = ["browserDemonstrations"] satisfies Array<keyof typeof FEATURES>
  for (const key of parents) {
    for (const deployment of ["cloud", "self_hosted"] satisfies Array<FeatureContext["deployment"]>) {
      const context = { ...base, deployment }
      assert.equal(resolveFeature(key, { ...context, overrides: { [key]: true } }).enabled, true)
      assert.equal(resolveFeature(key, {
        ...context,
        overrides: { [key]: true },
        rollouts: { [key]: { enabled: true, killed: true } },
      }).enabled, false)
      assert.equal(resolveFeature(key, {
        ...context,
        overrides: { [key]: true },
        memberOverrides: { [key]: false },
      }).enabled, false)
    }
  }
})

test("every key maps to a unique DEN_FEATURE_ name", () => {
  const names = FEATURE_KEYS.map(featureLockEnvName)
  for (const name of names) assert.match(name, /^DEN_FEATURE_[A-Z0-9]+(?:_[A-Z0-9]+)*$/)
  assert.equal(new Set(names).size, names.length)
  assert.equal(featureLockEnvName("browserDemonstrations"), "DEN_FEATURE_BROWSER_DEMONSTRATIONS")
})

test("environment: self_hosted by default, strict values, unknown keys warn", () => {
  const empty = parseFeatureEnvironment({})
  assert.equal(empty.deployment, "self_hosted")
  assert.deepEqual(empty.locks, {})
  assert.deepEqual(empty.problems, [])

  const parsed = parseFeatureEnvironment({
    DEN_DEPLOYMENT: "cloud",
    DEN_FEATURE_ENDED_SANDBOX_NOTICE: "true",
    DEN_FEATURE_BROWSER_DEMONSTRATIONS: "false",
    DEN_FEATURE_WORKBOT: "false",
    DEN_FEATURE_PERMISSIONS: "false",
    DEN_FEATURE_ORG_MANAGED_DASHBOARDS: "",
    DEN_FEATURE_NOT_A_THING: "true",
  })
  assert.equal(parsed.deployment, "cloud")
  assert.deepEqual(parsed.locks, { browserDemonstrations: false })
  assert.deepEqual(parsed.problems.map((problem) => [problem.variable, problem.fatal]), [["DEN_FEATURE_WORKBOT", false], ["DEN_FEATURE_PERMISSIONS", false], ["DEN_FEATURE_NOT_A_THING", false]])

  const fatal = parseFeatureEnvironment({ DEN_DEPLOYMENT: "prod", DEN_FEATURE_BROWSER_DEMONSTRATIONS: "yes" })
  assert.deepEqual(fatal.problems.map((problem) => [problem.variable, problem.fatal]), [["DEN_DEPLOYMENT", true], ["DEN_FEATURE_BROWSER_DEMONSTRATIONS", true]])
})

test("member overrides inherit by default and take priority over organization and everyone", () => {
  const key = "browserDemonstrations"
  const context: FeatureContext = { ...base, overrides: { [key]: false }, memberOverrides: { [key]: true } }
  assert.equal(resolveFeature(key, context).enabled, true)
  assert.equal(resolveFeature(key, context).source, "member")
  assert.equal(resolveFeature(key, { ...context, memberOverrides: {} }).enabled, false)
  assert.equal(resolveFeature(key, { ...base, overrides: { [key]: true }, memberOverrides: { [key]: false } }).enabled, false)
  // Other features and organization-only reads are unaffected.
  assert.equal(resolveFeature(key, { ...base, overrides: context.overrides }).enabled, false)
  assert.equal(resolveFeature("managedDeployments", context).enabled, resolveFeature("managedDeployments", base).enabled)
})

test("member overrides cannot bypass deployment restrictions, operator locks or the kill switch", () => {
  const key = "browserDemonstrations"
  const context: FeatureContext = { ...base, memberOverrides: { [key]: true } }
  assert.equal(resolveFeature(key, { ...context, locks: { [key]: false } }).source, "lock")
  assert.equal(resolveFeature(key, { ...context, locks: { [key]: false } }).enabled, false)
  assert.equal(resolveFeature(key, { ...context, rollouts: { [key]: { enabled: true, killed: true } } }).enabled, false)
  assert.equal(resolveFeature("managedDeployments", { ...base, deployment: "self_hosted", memberOverrides: { managedDeployments: true } }).enabled, false)
})
