# Completed rollout retirement

The first pass retired 37 temporary switches whose registry default was on and whose Cloud deployment rollout was enabled, available and not killed at audit time. It preserved the enabled implementation, not the off-state fallback.

A [second pass retires 18 additional globally enabled rollouts](../globally-enabled-retirement/README.md), even though their code defaults still said false. Retirement is based on the actual completed rollout and review of overrides, not a stale code default. There are now 55 retired switches across these two passes; the current retained registry is listed below.

## Retired switches

Cloud now includes 22 more features. Existing permissions, approvals, account requirements, and operator configuration for the underlying services still apply.

- The seven Cloud-only switches were removed from the registry. Older clients receive fixed availability values for `adminComputerSetup`, `agentSlackDm`, `browserToolApprovals`, `clientAccessControls`, `computerGrants`, `durableDesktopAnalytics`, `toolActivityHistory`.
- These 15 features remain opt-in on self-hosted deployments with their existing controls. Cloud ignores stored rollout settings for `artifactsCli`, `artifactWindows`, `conversationMentions`, `dictationPushToTalk`, `eventListeners`, `mediaUnderstanding`, `notify`, `officeVisualReview`, `onboardingImprovement`, `orgSettingsNavigation`, `pluginAgents`, `privateValues`, `providerAudience`, `toolInputSearch`, `workbotAdminPane`.

`unifiedFileActions` is standard on Cloud and self-hosted deployments. `gatewayIpNotifications` is standard on Cloud and stays unavailable on self-hosted deployments, where older clients receive a fixed `false`.

`automationSimpleReview` is retired on both deployments: the layouts it chose between are gone. The side chat experiments `sideChatActions`, `sideQuestions` and `singleSlotSidePane` were removed. Upgrades accept and ignore Helm values that still name any of the four.

The December pass folds 11 nested child flags under their parent flags and graduates 15 additional rollouts to GA:

- Nested under parent flags: `agentChatArtifacts`, `agentChatDesktop`, `agentConnectorChanges`, `agentSlackChannels` (under `personalAgents`), `agentCloudCoding` (under `personalAgents` + `cloudCoding`), `eventOnlyAgentRoutines` (under `personalAgents` + `eventListeners`), `cloudCodingSyncApprove` (under `cloudCoding`), `managedOpencodeConfigLock` (under `managedOpencodeConfig`), `managedGoogleCloudDeployments` (under `managedDeployments`), `computerSizes` (under `computerGrants` / `adminComputerSetup`), and `portableWorkbotWorkspaces` (under `workbotDifferently`).
- Graduated to GA: `artifactFastOpen`, `artifactShareLinks`, `microsoft365ReadResources`, `microsoft365CollaborationTools`, `teamsMeetingTranscripts`, `flatSessionPanes`, `composerInlineSuggestions`, `followUpDelivery`, `questionInThread`, `sessionTree`, `sideChatFromSelection`, `automationAtomicCancellation`, `mcpDiscoveryCancelStream`, `providerOauthPollSingleFlight`, and `workspaceSyncRetiredErrorFence`.

The late-November retirement graduates 26 additional flags to GA: `workbotWorkspaceAssistant`, `workbotDocuments`, `remoteComputers`, `remoteTasksOptIn`, `workbotCalmChat`, `workbotAgentCheckGate`, `workbotAgentSendCheck`, `workbotMobile`, `browserSecretHandles`, `activationLocalSetup`, `importOpencodeConnections`, `questionMinimize`, `connectionSelectedScopesOnly`, `lowStorageWarning`, `automationFailureNotifications`, `mcpThreads`, `gatewayOpenCodeSetup`, `providerFilterSyncFix`, `managedDeploymentAssistants`, `managedDeploymentConfigUpdates`, `automationSharing`, `chatSkillCardShare`, `managedDeploymentAwsSignIn`, `desktopSystemProxy`, `officeOutlinePreview`, and `automationArchiveRestore`. `opencodeV2Only` and `managedDeployments` remain behind feature flags. `workbotAgentCheckGate` and `workbotAgentSendCheck` remain Cloud-only.

The November follow-up makes `workbotAgentBrief`, `workbotProfileComputers`, `workbotDeviceActivity`, `workbotEnableAllConnectors`, `workbotAgentStoppedSources`, `chatRunCommands`, `chatTableExpand`, `sessionMultiSelect`, `followUpSuggestions`, `sideChatPanel`, `personalSkillPortability`, `denGreySidebar`, `litellmEntraMemberSignIn`, `sandboxTools`, `mcpThreadEvents`, `nativeMcpEvents` standard behavior on Cloud and self-hosted.

The November cleanup removes the opt-in paths for `connectEngineTools`, `connectStandardTools`, `connectionMcpServers`, `sandboxGateway`, and `workbotDocumentEditing`. The previous off behavior remains; historical overrides and operator locks are ignored.

Deploy-time `administratorRecovery` was also removed rather than graduated.
Upgrades accept and ignore its legacy Helm values and leave any already-granted
roles and historical feature rows in place.

- Connect: `googleCalendarRecurrence`, `googleDrivePdfText`, `desktopPersonalConnectors`, `outlookAttachments`.
- Artifacts: `appToolRepair`, `publicApps`, `appSites`.
- Desktop: `plainFreeModel`, `settledSessions`, `composerBackgroundTasks`, `agentQuestions`, `steadyLiveTurn`, `remoteSessionPush`.
- Administration and security: `ssoPerOrganization`, `superAdminPermissionSet`, `browserUploadPermissions`, `agentHarnessPermissions`.
- Computer and browser: `computerUse`, `computerSessionHistory`, `parallelComputerUse`, `browserUse`, `standardCodeMode`.
- Workbot: `workbotDriveFiles`, `workbotAccountMenu`, `workbotBrowserChat`, `workbotInstantOpen`, `workbotBrowserRecovery`, `workbotQuickReply`, `workbotWorkingStatus`, `workbotCenteredProfile`, `workbotBrowserPreview`, `workbotProfileSheet`, `workbotRemoteTasks`, `workbotProfileNav`, `workbotQuietCalendar`, `workbotSlackAnswerReply`.
- Sandboxes: `sandboxMicrosoft365`.

Browser recovery and sandbox Microsoft 365 remain **Cloud only**. Removing their rollout switch must not enable either on self-hosted deployments. All other retired features were available on both deployments.

## What remains enforced

GA does not mean unrestricted. Authentication, membership, roles, public-artifact eligibility, Web entitlements, organization and team settings, file-sharing approvals, computer access policies, native OS permissions and configured-provider requirements remain enforced. Removing a security feature's rollout gate makes its policy enforcement standard; it must not remove the policy itself.

`standardCodeMode` no longer chooses an interpreter by rollout. Previously saved Workflows still use their recorded interpreter; retirement does not rewrite them.

At the end of the second pass, 26 flags remained: unfinished rollouts and operational controls, including the two MCP event rollouts added since the first pass. This is a historical count, before later retirements. Age or an organization override alone does not justify graduation; managed deployments remain separately controlled.

## Compatibility

Retired keys remain in `RETIRED_FEATURE_KEYS`, so old admin inputs and Helm values are accepted and ignored rather than breaking upgrades. They are absent from the active registry and control plane and cannot gate new clients. Historical rollout, override, audit and usage rows are not deleted.

An older client may still expect a feature response key and interpret its absence as off. Fixed, response-only compatibility values keep those clients on the GA behavior; these are not adjustable rollouts and must not bypass actual browser/computer access checks. Keep existing compatibility responses during the transition. Deploy and verify the Den API, Den web, Workbot, runner and Desktop changes together, including older loaded UI bundles.

## Required production dry run before deployment

The deployment-wide audit is **not** an organization/member override audit. A read-only Cloud comparison using the query below was completed during this cleanup. Production results remain private. Before merging or deploying, refresh that comparison on each deployment to identify any subjects whose effective state would change; a previous Cloud check does not cover self-hosted operator locks or later changes. Do not treat local tests or globally enabled rollouts alone as proof of unchanged access.

The following query covers all 37 keys on Cloud. The previous default is 1 for each. On self-hosted deployments remove `workbotBrowserRecovery` and `sandboxMicrosoft365` from the CTE: their after-state stays off. Deployment-wide and operator-locked states must be checked first; an installation with operator locks must apply those locks before member and organization overrides.

```sql
WITH retiring AS (
  SELECT 'googleCalendarRecurrence' AS feature_key
  UNION ALL SELECT 'googleDrivePdfText'
  UNION ALL SELECT 'plainFreeModel'
  UNION ALL SELECT 'settledSessions'
  UNION ALL SELECT 'appToolRepair'
  UNION ALL SELECT 'publicApps'
  UNION ALL SELECT 'appSites'
  UNION ALL SELECT 'composerBackgroundTasks'
  UNION ALL SELECT 'agentQuestions'
  UNION ALL SELECT 'steadyLiveTurn'
  UNION ALL SELECT 'ssoPerOrganization'
  UNION ALL SELECT 'superAdminPermissionSet'
  UNION ALL SELECT 'desktopPersonalConnectors'
  UNION ALL SELECT 'workbotDriveFiles'
  UNION ALL SELECT 'workbotAccountMenu'
  UNION ALL SELECT 'workbotBrowserChat'
  UNION ALL SELECT 'workbotInstantOpen'
  UNION ALL SELECT 'workbotBrowserRecovery'
  UNION ALL SELECT 'workbotQuickReply'
  UNION ALL SELECT 'workbotWorkingStatus'
  UNION ALL SELECT 'workbotCenteredProfile'
  UNION ALL SELECT 'workbotBrowserPreview'
  UNION ALL SELECT 'workbotProfileSheet'
  UNION ALL SELECT 'workbotRemoteTasks'
  UNION ALL SELECT 'workbotProfileNav'
  UNION ALL SELECT 'workbotQuietCalendar'
  UNION ALL SELECT 'workbotSlackAnswerReply'
  UNION ALL SELECT 'browserUploadPermissions'
  UNION ALL SELECT 'agentHarnessPermissions'
  UNION ALL SELECT 'computerUse'
  UNION ALL SELECT 'computerSessionHistory'
  UNION ALL SELECT 'parallelComputerUse'
  UNION ALL SELECT 'browserUse'
  UNION ALL SELECT 'remoteSessionPush'
  UNION ALL SELECT 'sandboxMicrosoft365'
  UNION ALL SELECT 'standardCodeMode'
  UNION ALL SELECT 'outlookAttachments'
), subjects AS (
  SELECT id AS organization_id, NULL AS member_id FROM organization
  UNION ALL
  SELECT organization_id, id AS member_id FROM member WHERE joined_at IS NOT NULL
), resolved AS (
  SELECT s.organization_id, s.member_id, f.feature_key,
    CASE WHEN COALESCE(r.killed, 0) = 1 THEN 0
      ELSE COALESCE(m.enabled, o.enabled, r.enabled, 1) END AS before_enabled
  FROM subjects s CROSS JOIN retiring f
  LEFT JOIN feature_rollout r ON r.feature_key = f.feature_key
  LEFT JOIN organization_feature o
    ON o.organization_id = s.organization_id AND o.feature_key = f.feature_key
  LEFT JOIN member_feature m
    ON m.member_id = s.member_id AND m.feature_key = f.feature_key
)
SELECT * FROM resolved WHERE before_enabled = 0;
```

Keep all results private. Review every intentionally disabled subject before rollout; removing a gate must not silently bypass a safety decision. Do not automatically change overrides or delete their history. Refresh this comparison immediately before deployment.

## First-pass verification

- Feature registry tests, including retirement and ignored operator-lock regression coverage, pass. The two new retirement tests fail against the original registry and pass after cleanup.
- Desktop app, local server, Den API, Den web and Workbot typechecks pass on Node 24.22.1.
- Focused computer-control, API/security, Workbot and Den tests pass, including response-only compatibility checks.
- `pnpm features:check`, `pnpm check:node-source-imports` and `git diff --check` pass.
- `pnpm den:contract` succeeds using a disposable local MySQL database and temporary account, both cleaned up. Generated OpenAPI and SDK outputs remain ignored.
- Full E2E verification is **incomplete**. The account-menu proof was skipped under its default placement; the headless Desktop smoke reached only the startup overlay, not a usable feature journey. These are not counted as passes.
- `pnpm --dir evals typecheck` still fails at `evals/proofs/local-models-policy.proof.test.ts:70` because `timeoutMs` is not a `ClickOptions` property. The same command and error were reproduced on a clean control at the base revision `4980ef5beb`; that unrelated proof is unchanged.

## Rollback

Revert this code change to restore the switches and their checks. Their historical database state remains available. After retirement there is no per-feature kill switch for these 37 behaviors; operational settings and actual access policies remain in effect.

## Flags intentionally retained

November 2026 follow-up: `teamSettingsSidebar` was removed; `workbotSettingsTabs`
and Cloud sandbox-only `sandboxSlack` and `sandboxModelChoice` became standard behavior without rollout switches; desktop `settingsFind` (Cmd/Ctrl+F on a settings page) is always on.

These remain controlled rollouts or operational switches. Neither a stale code default nor a single-organization override is sufficient evidence of GA. The 18 deployment-wide completed rollouts listed in the second-pass guide are no longer in this registry.

| Key | Feature |
| --- | --- |
| `remoteDesktopDeviceLogin` | Remote desktop device sign-in |
| `opencodeV2Only` | OpenCode v2 only |
| `managedDeployments` | Managed deployments |
| `browserDemonstrations` | Workbot: teach browser tasks |
