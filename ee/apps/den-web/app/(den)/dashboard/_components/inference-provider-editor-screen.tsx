"use client";

import { dashboardLocation } from "../../_lib/dashboard-host";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { PublicPart } from "@openwork/ui/modules";
import { Globe, LockKeyhole, Plus, User, Users } from "lucide-react";
import type { GatewayProviderTestResult } from "@openwork/types/den/gateway";
import { createAuditOperationContext, type AuditOperationContext } from "@openwork/types/den/audit";
import { DenBrandMark } from "../../_components/ui/brand-mark";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenCombobox } from "../../_components/ui/combobox";
import { DenInlineEditableTitle } from "../../_components/ui/inline-editable-title";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSecretInput } from "../../_components/ui/secret-input";
import { DenSegmented } from "../../_components/ui/segmented";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { GatewayModelScopePicker } from "./gateway-model-scope-picker";
import { GatewayKeyReplacement } from "./gateway-key-replacement";
import { DenStickyActionBar } from "../../_components/ui/sticky-action-bar";
import { DenSwitch } from "../../_components/ui/switch";
import { getAiGatewayProvidersRoute, getNewAiGatewayProviderRoute, orgFeatureEnabled } from "../../_lib/den-org";
import { bedrockGuardrailSettingsError, gatewayMemberSignInMethod } from "@openwork/types/den/inference";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { ConfirmDialog } from "./item-list";
import { deleteGatewayResource, deleteInferenceProvider, issueAwsExternalId, saveGatewayResource, saveInferenceProvider, testInferenceProvider, useInferenceProvider, useOrgInferenceProviders } from "./inference-provider-data";
import {
  accessFromGrants, bedrockGuardrailPatch, googleScopePatch, buildInferenceProviderRequestBody, EMPTY_AWS_SSO, filterSupportedGatewayCatalogModels, getAwsKeysError, getAwsSsoError, getMemberSignInBrand, getMemberSignInMethod, getReusableAwsKeyProviders, getNewInferenceProviderSettings, getRequiredSettingKeys, getSettingLabel,
  isAmazonBedrockNpm, isAwsRegion, isGoogleVertexNpm, isMicrosoftTenantId, isSupportedGatewayNpm, MEMBER_SIGN_IN_DOC_URLS, syncInferenceProviderMatrix, trimAwsSso, type AwsKeysInput, type AwsSsoInput, type InferenceProviderFormInput,
} from "./inference-provider-request";
import { LITELLM_PROVIDER_ID } from "./litellm-provider-data";
import { TRUEFOUNDRY_PROVIDER_ID } from "./truefoundry-provider-data";
import { TrueFoundryProviderScreen } from "./truefoundry-provider-screen";
import { LiteLlmProviderScreen } from "./litellm-provider-screen";
import { CustomProviderManageScreen } from "./custom-provider-manage-screen";
import { isGatewayCustomProviderId } from "@openwork/types/den/gateway-custom-providers";
import { formatProviderTimestamp, getProviderDocUrl, getProviderEnvNames, getProviderIconSlug, getProviderNpmPackage, requestLlmProviderCatalogDetail, type DenModelsDevProviderDetail } from "./llm-provider-data";
import { normalizeAzureResourceNameInput } from "./llm-provider-guided";
import { pickTestModel, sortModelsNewestFirst } from "./gateway-provider-models";
import { ProviderRemovalUsageLimits, useProviderRemovalUsageLimits } from "./provider-removal-usage-limits";
import type { ProviderAccessValue } from "./llm-provider-pickers";

const CARD = "rounded-[12px] border border-gray-100 bg-white p-4";
const CARD_TITLE = "text-[13px] font-medium text-gray-900";
const LABEL = "mt-3 block text-[12px] font-medium text-gray-700";
const MONO_INPUT = "font-mono text-[12px]";
const EMPTY_AWS_KEYS: AwsKeysInput = { accessKeyId: "", secretAccessKey: "", sessionToken: "" };
const SETTING_PLACEHOLDERS: Record<string, string> = { region: "us-east-1" };
const AWS_SSO_FIELDS: Array<{ key: keyof AwsSsoInput; label: string; placeholder: string }> = [
  { key: "startUrl", label: "AWS access portal URL", placeholder: "https://d-xxxxxxxxxx.awsapps.com/start" },
  { key: "region", label: "IAM Identity Center region", placeholder: "us-east-1" },
  { key: "accountId", label: "AWS account ID", placeholder: "123456789012" },
  { key: "roleName", label: "Permission set name", placeholder: "BedrockInference" },
];

export function InferenceProviderEditorScreen({ inferenceProviderId, catalogProviderId, embedded = false }: { inferenceProviderId?: string; catalogProviderId?: string; embedded?: boolean }) {
  const Heading = embedded ? "h2" : "h1";
  const router = useRouter();
  const { orgId, orgSlug, orgContext, runReauthableAction, reauthDialogOpen } = useOrgDashboard();
  const { provider, busy, error, reload } = useInferenceProvider(orgId, inferenceProviderId ?? null);
  const [detail, setDetail] = useState<DenModelsDevProviderDetail | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(true);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [providerId, setProviderId] = useState(catalogProviderId ?? "");
  const [name, setName] = useState("");
  const [pickedModelIds, setModelIds] = useState<string[]>([]);
  const [allowAllModels, setAllowAllModels] = useState(true);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [credentialMode, setCredentialMode] = useState<"org" | "member">("org");
  const [federated, setFederated] = useState(false);
  const [federationTarget, setFederationTarget] = useState("");
  const [roleExternalId, setRoleExternalId] = useState("");
  const [externalIdError, setExternalIdError] = useState<string | null>(null);
  const [externalIdAttempt, setExternalIdAttempt] = useState(0);
  const [externalIdCopied, setExternalIdCopied] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [apiKeyValues, setApiKeyValues] = useState<Record<string, string>>({});
  const [serviceAccountJson, setServiceAccountJson] = useState("");
  const [awsKeys, setAwsKeys] = useState<AwsKeysInput>(EMPTY_AWS_KEYS);
  const [reuseKeysFrom, setReuseKeysFrom] = useState<string | null>(null);
  const { inferenceProviders } = useOrgInferenceProviders(orgId);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthTenantId, setOauthTenantId] = useState("");
  const [awsSso, setAwsSso] = useState<AwsSsoInput>(EMPTY_AWS_SSO);
  const [rotationAcknowledged, setRotationAcknowledged] = useState(false);
  const [callbackCopied, setCallbackCopied] = useState(false);
  const [replacingKey, setReplacingKey] = useState(false);
  const [editingSet, setEditingSet] = useState<string | null>(null);
  const [access, setAccess] = useState<ProviderAccessValue>({ allMembers: true, memberIds: [], teamIds: [] });
  const [adding, setAdding] = useState<"person" | "team" | null>(null);
  const [removingAccess, setRemovingAccess] = useState<{ type: "team" | "member"; id: string; name: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [providerTest, setProviderTest] = useState<{ state: "running" } | { state: "done"; result: GatewayProviderTestResult } | null>(null);
  const testedConfig = useRef<string | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
  const removalLimits = useProviderRemovalUsageLimits({ orgId, providerId: provider?.id ?? "", open: confirmDelete && Boolean(provider), providers: inferenceProviders });
  const accessSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (provider && !catalogBusy && dashboardLocation().hash === "#gateway-access-heading") {
      accessSection.current?.scrollIntoView({ block: "start" });
    }
  }, [provider?.id, catalogBusy]);
  const initializedProviderId = useRef<string | null>(null);
  const initializedNewProviderId = useRef<string | null>(null);

  useEffect(() => { if (catalogProviderId) setProviderId(catalogProviderId); }, [catalogProviderId]);

  useEffect(() => {
    if (!provider || initializedProviderId.current === provider.id) return;
    initializedProviderId.current = provider.id;
    setProviderId(provider.providerId);
    setName(provider.name);
    setModelIds(provider.modelIds ?? provider.catalogModels.map((model) => model.id));
    setAllowAllModels(provider.modelIds !== null && provider.modelIds.length === 0);
    setSettings(provider.settings);
    setCredentialMode(provider.credentialSets[0]?.credentialMode ?? provider.credentialMode);
    const savedCredential = provider.credentials?.find(row => row.credentialSetId === provider.credentialSets[0]?.id && row.subject === "org" && row.status === "active");
    const savedKind = savedCredential?.kind;
    setFederated(savedKind === "aws_assume_role" || savedKind === "gcp_workload_identity");
    setFederationTarget("");
    setRoleExternalId(savedCredential?.externalId ?? "");
    setOauthClientId(provider.credentialSets[0]?.oauthClientId ?? provider.oauthClientId ?? "");
    setOauthClientSecret("");
    setOauthTenantId(provider.credentialSets[0]?.oauthTenantId ?? "");
    setAwsSso(provider.credentialSets[0]?.awsSso ?? EMPTY_AWS_SSO);
    setApiKey("");
    setApiKeyValues({});
    setServiceAccountJson("");
    setAwsKeys(EMPTY_AWS_KEYS);
    setReplacingKey(false);
    setEditingSet(null);
    setRotationAcknowledged(false);
    setCallbackCopied(false);
    setAccess(accessFromGrants(provider.accessGrants));
  }, [provider]);

  useEffect(() => {
    setDetail(null);
    setCatalogError(null);
    if (!orgId || !providerId || providerId === LITELLM_PROVIDER_ID || providerId === TRUEFOUNDRY_PROVIDER_ID || isGatewayCustomProviderId(providerId)) { setCatalogBusy(false); return; }
    let cancelled = false;
    setCatalogBusy(true);
    void requestLlmProviderCatalogDetail(orgId, providerId)
      .then((result) => {
        if (cancelled) return;
        setDetail(result);
        if (!inferenceProviderId) {
          setName((current) => current || result.name);
          if (initializedNewProviderId.current !== providerId) {
            initializedNewProviderId.current = providerId;
            setSettings((current) => ({ ...getNewInferenceProviderSettings(getProviderNpmPackage(result.config)), ...current }));
          }
        }
      })
      .catch(() => { if (!cancelled) setCatalogError("Could not load this provider's models. Existing configuration has not changed."); })
      .finally(() => { if (!cancelled) setCatalogBusy(false); });
    return () => { cancelled = true; };
  }, [orgId, providerId, inferenceProviderId, catalogAttempt]);

  const npm = detail ? getProviderNpmPackage(detail.config) : null;
  const vertex = isGoogleVertexNpm(npm);
  const bedrock = isAmazonBedrockNpm(npm);
  const federationAvailable = (vertex || bedrock) && orgFeatureEnabled(orgContext, "gatewayCloudFederation");
  const usingFederation = credentialMode === "org" && federated && (vertex || bedrock);
  const guardrailsEnabled = providerId === "amazon-bedrock" && orgFeatureEnabled(orgContext, "bedrockGuardrails");
  const savedGoogleScope = provider?.settings.googleScope ?? (orgFeatureEnabled(orgContext, "vertexAiScope") ? "vertex-ai" : "cloud-platform");
  const googleScope = settings.googleScope === "vertex-ai" || settings.googleScope === "cloud-platform" ? settings.googleScope : savedGoogleScope === "vertex-ai" ? "vertex-ai" : "cloud-platform";
  const reusableKeyProviders = !inferenceProviderId && bedrock ? getReusableAwsKeyProviders(inferenceProviders) : [];
  const reuseSource = reusableKeyProviders.find((entry) => entry.id === reuseKeysFrom) ?? null;
  const envNames = detail ? getProviderEnvNames(detail.config) : [];
  const signInMethod = getMemberSignInMethod(providerId);
  const offeredSignInMethod = gatewayMemberSignInMethod(providerId);
  const memberSignInSupported = signInMethod !== null;
  const configuredSet = provider?.credentialSets[0] ?? null;
  const invalidatesCredentials = Boolean(configuredSet && (
    configuredSet.credentialMode !== credentialMode ||
    (credentialMode === "member" && (oauthClientId.trim() !== (configuredSet.oauthClientId ?? "") || oauthClientSecret.trim()
      || (signInMethod === "microsoft" && oauthTenantId.trim().toLowerCase() !== (configuredSet.oauthTenantId ?? ""))
      || (signInMethod === "aws_sso" && JSON.stringify(trimAwsSso(awsSso)) !== JSON.stringify(configuredSet.awsSso ?? EMPTY_AWS_SSO))))
  ));
  const keySaved = Boolean(configuredSet?.configured && configuredSet.credentialMode === credentialMode);
  const separateKeys = provider && orgFeatureEnabled(orgContext, "modelCredentialHealth") && credentialMode === "org"
    ? provider.credentialSets.filter(set => set.credentialMode === "org" && set.status === "active" && set.configured
      && provider.credentials?.some(item => item.credentialSetId === set.id && item.kind === "api_key" && item.status === "active" && item.subject === "org"))
    : [];
  const displayName = detail?.name ?? provider?.name ?? "provider";
  const models = useMemo(() => detail ? sortModelsNewestFirst(filterSupportedGatewayCatalogModels(detail.config, detail.models)) : [], [detail]);
  const modelIds = useMemo(() => {
    const supportedIds = new Set(models.map((model) => model.id));
    return pickedModelIds.filter((id) => supportedIds.has(id));
  }, [models, pickedModelIds]);
  const formInput: InferenceProviderFormInput = {
    name, providerId, modelIds: allowAllModels ? [] : modelIds, credentialMode, status: "active",
    settings, envNames, apiKey, apiKeyValues, serviceAccountJson, oauthClientId, oauthClientSecret, access,
    ...(signInMethod === "microsoft" ? { oauthTenantId } : {}), ...(signInMethod === "aws_sso" ? { awsSso } : {}),
    ...(usingFederation ? { federation: bedrock ? { kind: "aws_assume_role" as const, target: federationTarget, externalId: roleExternalId } : { kind: "gcp_workload_identity" as const, target: federationTarget } } : {}),
    ...(bedrock ? { awsKeys, reuseCredentialFrom: reuseSource?.id ?? null } : {}),
  };
  const needsExternalId = usingFederation && bedrock && !roleExternalId;
  useEffect(() => {
    if (!needsExternalId) return;
    let cancelled = false;
    setExternalIdError(null);
    issueAwsExternalId()
      .then((externalId) => { if (!cancelled) setRoleExternalId(externalId); })
      .catch((cause) => { if (!cancelled) setExternalIdError(cause instanceof Error ? cause.message : "Could not create an external ID."); });
    return () => { cancelled = true; };
  }, [needsExternalId, externalIdAttempt]);

  const testRequired = !provider && credentialMode === "org";
  const testModelId = pickTestModel(models, allowAllModels ? null : modelIds);
  const configFingerprint = JSON.stringify(formInput);
  const testPassed = providerTest?.state === "done" && providerTest.result.ok;

  useEffect(() => {
    if (testedConfig.current === configFingerprint) return;
    testedConfig.current = null;
    setProviderTest(null);
  }, [configFingerprint]);
  const scopeModels = useMemo(() => models.map((model) => ({ id: model.id, name: model.name, source: displayName })), [models, displayName]);
  const grantMeta = (audience: { type: "team"; teamId: string } | { type: "member"; memberId: string }) => {
    const grant = provider?.accessGrants.find((entry) => JSON.stringify(entry.audience) === JSON.stringify(audience));
    return grant ? "assigned" : "will be assigned when you save";
  };

  function changeCredentialMode(mode: "org" | "member") {
    setEditingSet(null);
    setCredentialMode(mode);
    setOauthClientSecret("");
    setApiKey("");
    setApiKeyValues({});
    setServiceAccountJson("");
    setAwsKeys(EMPTY_AWS_KEYS);
    setReuseKeysFrom(null);
    setRotationAcknowledged(false);
  }

  async function syncAccessAndCredential(auditContext: AuditOperationContext) {
    if (!provider) return;
    await syncInferenceProviderMatrix({
      provider, allowAllModels, modelIds, credentialMode, access,
      credentialBody: buildInferenceProviderRequestBody(formInput),
      saveResource: (id, input) => saveGatewayResource(provider.id, id, input, auditContext),
      deleteResource: (resource, id) => deleteGatewayResource(provider.id, resource, id, auditContext),
    });
  }

  function configurationError(): string | null {
    if (catalogError) return "Retry the provider catalog first.";
    if (!detail || detail.id !== providerId) return "Wait for the provider catalog to load.";
    if (!models.length) return "No models are available for this provider. Retry loading the models.";
    if (!isSupportedGatewayNpm(npm)) return "This provider is not supported by AI Gateway.";
    if (!allowAllModels && !modelIds.length) return "Pick at least one model, or choose all models.";
    for (const key of getRequiredSettingKeys(npm, providerId)) if (!settings[key]?.trim()) return `${getSettingLabel(key, providerId)} is required.`;
    if (bedrock && !isAwsRegion(settings.region?.trim() ?? "")) return "Enter an AWS region code such as us-east-1.";
    const guardrailError = guardrailsEnabled ? bedrockGuardrailSettingsError(providerId, settings) : null;
    if (guardrailError) return guardrailError;
    if (usingFederation) {
      const savedKind = provider?.credentials?.find(row => row.credentialSetId === configuredSet?.id && row.subject === "org" && row.status === "active")?.kind;
      if (!federationTarget.trim() && savedKind !== formInput.federation?.kind) return bedrock ? "Enter the role ARN." : "Enter the service account email.";
      if (needsExternalId) return externalIdError ? "Retry creating the external ID first." : "Wait for the external ID to appear.";
      return null;
    }
    if (credentialMode === "org" && !hasSharedKey() && provider?.credentials?.some(row => row.credentialSetId === configuredSet?.id && row.status === "active" && (row.kind === "aws_assume_role" || row.kind === "gcp_workload_identity"))) return "Enter a replacement credential.";
    return bedrock && !reuseSource ? getAwsKeysError(awsKeys) : null;
  }

  function hasSharedKey() {
    if (usingFederation) return Boolean(federationTarget.trim());
    return vertex ? Boolean(serviceAccountJson.trim()) : bedrock ? Boolean(reuseSource || (awsKeys.accessKeyId.trim() && awsKeys.secretAccessKey.trim())) : envNames.length > 1 ? Object.values(apiKeyValues).some((value) => value.trim()) : Boolean(apiKey.trim());
  }

  async function testProvider() {
    setSaveError(null);
    const fail = (message: string) => setProviderTest({ state: "done", result: { ok: false, model: testModelId ?? "", status: null, code: "invalid_configuration", message } });
    const invalid = configurationError();
    if (invalid) return fail(invalid);
    if (!testModelId) return fail("Pick at least one model to test.");
    if (!hasSharedKey()) return fail("Paste a key to test.");
    const fingerprint = configFingerprint;
    const model = testModelId;
    testedConfig.current = fingerprint;
    setProviderTest({ state: "running" });
    const body = buildInferenceProviderRequestBody({ ...formInput, name: name.trim() || displayName });
    let result: GatewayProviderTestResult | null = null;
    try {
      await runReauthableAction("test-inference-provider", async () => {
        result = await testInferenceProvider({ providerId: body.providerId, model, settings: body.settings, credential: body.credential, apiKeys: body.apiKeys, reuseCredentialFrom: body.reuseCredentialFrom });
      });
    } catch (cause) {
      result = { ok: false, model, status: null, code: "test_failed", message: cause instanceof Error ? cause.message : "Could not test the provider." };
    }
    if (testedConfig.current !== fingerprint) return;
    setProviderTest(result ? { state: "done", result } : null);
  }

  async function save() {
    if (editingSet) return;
    setSaveError(null);
    if (testRequired && !testPassed) return setSaveError(`Test ${displayName} before adding it.`);
    if (invalidatesCredentials && !rotationAcknowledged) return setSaveError("Confirm that members will need to reconnect before saving this change.");
    const invalid = configurationError();
    if (invalid) return setSaveError(invalid);
    const granting = access.allMembers || access.teamIds.length > 0 || access.memberIds.length > 0;
    if (!configuredSet && granting && credentialMode === "org" && !hasSharedKey()) return setSaveError("Paste a key before sharing these models.");
    if (credentialMode === "member") {
      if (!signInMethod) return setSaveError("People can't sign in to this provider with their own account.");
      if (signInMethod === "aws_sso") {
        const ssoError = getAwsSsoError(awsSso);
        if (ssoError) return setSaveError(ssoError);
      } else {
        if (signInMethod === "microsoft" && !isMicrosoftTenantId(oauthTenantId)) return setSaveError("Enter the Microsoft Entra directory (tenant) ID.");
        if (!oauthClientId.trim() || (!oauthClientSecret.trim() && !configuredSet?.hasOauthClientSecret)) {
          return setSaveError(signInMethod === "microsoft" ? "People sign in needs the Entra application (client) ID and a client secret." : "People sign in needs a Google OAuth client ID and secret.");
        }
      }
    }
    setSaving(true);
    const auditContext = createAuditOperationContext();
    try {
      await runReauthableAction("save-inference-provider", async () => {
        if (!provider) {
          await saveInferenceProvider({ inferenceProviderId: null, body: buildInferenceProviderRequestBody({ ...formInput, name: name.trim() || displayName }), auditContext });
        } else {
          await saveInferenceProvider({ inferenceProviderId: provider.id, body: { name: name.trim() || provider.name, modelIds: allowAllModels ? [] : modelIds, status: "active", settings: vertex && googleScopePatch(settings, savedGoogleScope) ? { ...bedrockGuardrailPatch(settings, provider.settings, guardrailsEnabled), ...googleScopePatch(settings, savedGoogleScope) } : bedrockGuardrailPatch(settings, provider.settings, guardrailsEnabled) }, auditContext });
          await syncAccessAndCredential(auditContext);
          await reload();
        }
        router.push(getAiGatewayProvidersRoute(orgSlug));
        router.refresh();
      });
    } catch (cause) {
      if (provider) await reload().catch(() => {});
      setSaveError(cause instanceof Error ? cause.message : "Could not save the provider.");
    } finally { setSaving(false); }
  }

  async function changePersistentReasoning(value: "enabled" | "disabled") {
    if (!provider || saving || provider.providerId !== "openai") return;
    setSaveError(null);
    setSaving(true);
    try {
      await runReauthableAction("save-inference-provider", async () => {
        await saveInferenceProvider({ inferenceProviderId: provider.id, body: { settings: { persistentReasoning: value } },
          auditContext: createAuditOperationContext() });
        await reload();
      });
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "Could not update Persistent reasoning.");
    } finally { setSaving(false); }
  }

  async function remove() {
    if (!provider || saving) return;
    setSaving(true);
    setSaveError(null);
    const auditContext = createAuditOperationContext();
    try {
      await runReauthableAction("delete-inference-provider", async () => {
        await deleteInferenceProvider(provider.id, auditContext, removalLimits.requestChoice());
        setConfirmDelete(false);
        router.push(getAiGatewayProvidersRoute(orgSlug));
        router.refresh();
      });
    } catch (cause) {
      if (removalLimits.handleRemoveError(cause)) return;
      setSaveError(cause instanceof Error ? cause.message : "Could not remove the provider.");
    } finally { setSaving(false); }
  }

  if (inferenceProviderId && !provider) {
    return (
      <div className={embedded ? undefined : "mx-auto max-w-[860px] px-6 py-6"}>
        <PublicPart path="dashboard.gateway.editor.back" value={{ label: "Back to AI Providers" }}>
          {({ label }) => <Link href={getAiGatewayProvidersRoute(orgSlug)} className="text-[12px] text-gray-500 hover:text-gray-900">{label}</Link>}
        </PublicPart>
        {busy ? (
          <PublicPart path="dashboard.gateway.editor.loading" value={{ label: "Loading provider" }}>
            {({ label }) => (
              <div className="mt-3 flex flex-col gap-3" aria-busy="true" aria-label={label} data-testid="gateway-provider-loading">
                <DenSkeleton className="mb-2 h-7 w-48" />
                {[0, 1, 2].map((index) => <div key={index} className={CARD}><DenSkeleton className="h-4 w-24" /><DenSkeleton className="mt-3 h-8 w-full" /><DenSkeleton className="mt-3 h-8 w-full" /></div>)}
              </div>
            )}
          </PublicPart>
        ) : <DenNotice className="mt-4" tone="error" message={error ? "Could not load this provider. Retry or return to AI Providers." : "Provider not found. Return to AI Providers."} action={
          <PublicPart path="dashboard.gateway.editor.retry" value={{ label: "Retry" }}>
            {({ label }) => <DenButton size="sm" variant="secondary" onClick={() => void reload()}>{label}</DenButton>}
          </PublicPart>
        } />}
      </div>
    );
  }
  if (provider?.providerId === LITELLM_PROVIDER_ID) return <LiteLlmProviderScreen provider={provider} reload={reload} embedded={embedded} />;
  if (provider?.providerId === TRUEFOUNDRY_PROVIDER_ID) return <TrueFoundryProviderScreen provider={provider} reload={reload} embedded={embedded} />;
  if (provider && isGatewayCustomProviderId(provider.providerId)) return <CustomProviderManageScreen key={provider.id} provider={provider} reload={reload} embedded={embedded} />;

  const teams = orgContext?.teams ?? [];
  const members = orgContext?.members ?? [];
  const focused = orgFeatureEnabled(orgContext, "onboardingImprovement");
  const selectedTeams = teams.filter((team) => access.teamIds.includes(team.id));
  const includedIds = new Set([...access.memberIds, ...selectedTeams.flatMap((team) => team.memberIds)]);
  const included = members.filter((member) => access.allMembers || includedIds.has(member.id));
  const teamOptions = teams.filter((team) => !access.teamIds.includes(team.id)).map((team) => ({ value: team.id, label: team.name, description: `${team.memberIds.length} ${team.memberIds.length === 1 ? "member" : "members"}` }));
  const memberOptions = members.filter((member) => !access.memberIds.includes(member.id)).map((member) => ({ value: member.id, label: member.user.name, description: member.user.email }));
  const retryModels = (
    <PublicPart path="dashboard.gateway.models.retry" value={{ label: "Retry" }}>
      {({ label }) => (
        <DenButton size="sm" variant="secondary" data-testid="gateway-models-retry" onClick={() => { setSaveError(null); setCatalogAttempt((current) => current + 1); }}>
          {label}
        </DenButton>
      )}
    </PublicPart>
  );

  return (
    <div className={embedded ? "pb-28" : "mx-auto max-w-[860px] px-6 py-6 pb-28"}>
      <nav className="text-[12px] text-gray-500" aria-label="Breadcrumb">
        <PublicPart path="dashboard.gateway.editor.providers" value={{ label: "AI Providers" }}>
          {({ label }) => <Link href={getAiGatewayProvidersRoute(orgSlug)} className="hover:text-gray-900">{label}</Link>}
        </PublicPart>
        {!provider ? <>
          <span className="mx-1.5 text-[var(--dls-text-secondary)]">/</span>
          <PublicPart path="dashboard.gateway.editor.catalog" value={{ label: "Add a provider" }}>
            {({ label }) => <Link href={getNewAiGatewayProviderRoute(orgSlug)} className="hover:text-gray-900">{label}</Link>}
          </PublicPart>
        </> : null}
        <span className="mx-1.5 text-[var(--dls-text-secondary)]">/</span><span className="text-gray-900">{displayName}</span>
      </nav>
      <div className="mt-3 flex items-center gap-3">
        <DenBrandMark name={displayName} simpleIconSlug={getProviderIconSlug(providerId)} serviceUrl={detail?.doc ?? (provider ? getProviderDocUrl(provider.providerConfig) : null)} className="h-8 w-8 rounded-[8px]" imageClassName="h-4 w-4" />
        <PublicPart path="dashboard.gateway.editor.name" value={{}}>
          <DenInlineEditableTitle as={Heading} className="text-[20px] font-medium tracking-[-0.02em] text-gray-900" testId="gateway-provider-title"
            prefix={provider ? null : "Add "} value={name} onChange={setName} placeholder={provider?.name ?? displayName} />
        </PublicPart>
      </div>
      {saveError ? <DenNotice tone="error" message={saveError} className="mt-4" /> : null}
      {provider?.catalogWarning ? <DenNotice tone="warning" message={provider.catalogWarning} className="mt-4" /> : null}

      <section className={`${CARD} mt-5`} aria-labelledby="gateway-key-heading">
        <PublicPart path="dashboard.gateway.editor.credentials.heading" value={{ label: "Key" }}>
          {({ label }) => <h2 id="gateway-key-heading" className={CARD_TITLE}>{label}</h2>}
        </PublicPart>
        <DenSegmented<"org" | "member" | "federated"> className="mt-3" aria-label="Credential mode" value={usingFederation ? "federated" : credentialMode} options={[
          { value: "org", label: "Shared API key" },
          { value: "member", label: "Each member signs in", disabled: !memberSignInSupported },
          ...(federationAvailable || usingFederation ? [{ value: "federated" as const, label: bedrock ? "Cross-account role" : "Workload identity" }] : []),
        ]} onChange={(mode) => {
          setFederated(mode === "federated");
          setFederationTarget("");
          changeCredentialMode(mode === "federated" ? "org" : mode);
        }} />
        {!memberSignInSupported ? <p className="mt-3 flex items-center gap-2 text-sm text-[var(--dls-text-secondary)]" data-testid="gateway-member-sign-in-locked"><LockKeyhole aria-hidden="true" className="size-4" strokeWidth={1.5} />{offeredSignInMethod ? `${getMemberSignInBrand(offeredSignInMethod)} sign-in isn't turned on for your organization yet. Ask an OpenWork platform admin to turn it on.` : "People can't sign in to this provider with their own account."}</p> : null}
        {getRequiredSettingKeys(npm, providerId).map((key) => (
          <label key={key} className={LABEL}>
            {getSettingLabel(key, providerId)}
            <DenInput className={`mt-1.5 ${MONO_INPUT}`} readOnly={Boolean(provider)} value={settings[key] ?? ""} placeholder={SETTING_PLACEHOLDERS[key]} data-testid={`gateway-setting-${key}`}
              onChange={(event) => setSettings((current) => ({ ...current, [key]: key === "resourceName" ? normalizeAzureResourceNameInput(event.target.value) : event.target.value }))} />
          </label>
        ))}
        {provider?.providerId === "openai" ? <PublicPart path="dashboard.gateway.editor.credentials.persistent" value={{}}>
          <div className="mt-4">
            <p className="text-[12px] font-medium text-gray-700">Persistent reasoning</p>
            <p className="mt-1.5 text-xs text-[var(--dls-text-secondary)]">
              Members with GPT-6.3 Astra access can choose Persistent for up to 24 hours per message. This can increase costs.
              Requires an organization key with OpenAI Persistent reasoning access. Changes apply immediately and leave extension assignments intact.
            </p>
            <DenButton className="mt-2" size="sm" variant="secondary" disabled={saving || busy} data-testid="gateway-persistent"
              onClick={() => void changePersistentReasoning(provider.settings.persistentReasoning === "enabled" ? "disabled" : "enabled")}>
              {provider.settings.persistentReasoning === "enabled" ? "Disable Persistent" : "Allow Persistent"}
            </DenButton>
          </div>
        </PublicPart> : null}
        {vertex ? <div className="mt-4" data-testid="gateway-google-scope">
          <p className="text-[12px] font-medium text-gray-700">Google access</p>
          <DenSegmented<"vertex-ai" | "cloud-platform"> className="mt-1.5" aria-label="Google access scope" value={googleScope} options={[
            { value: "vertex-ai", label: "Vertex AI only" },
            { value: "cloud-platform", label: "Google Cloud (legacy)" },
          ]} onChange={(value) => setSettings((current) => ({ ...current, googleScope: value }))} />
          <p className="mt-2 text-xs text-[var(--dls-text-secondary)]">
            {googleScope === "vertex-ai" ? "Asks Google for Vertex AI access only. Gemini token counting is not available." : "Asks Google for the broader Google Cloud access. Keep it if you need Gemini token counting."}
            {provider && credentialMode === "member" && googleScope !== savedGoogleScope ? " Members who signed in with Google connect again after you save." : ""}
          </p>
        </div> : null}
        {guardrailsEnabled ? <div className="mt-4 border-t border-[var(--dls-border)] pt-3" data-testid="gateway-bedrock-guardrails">
          <h3 className="text-sm font-medium">Bedrock guardrail</h3>
          <label className={LABEL}>Guardrail ID or ARN
            <DenInput className={`mt-1.5 ${MONO_INPUT}`} value={settings.guardrailIdentifier ?? ""} autoComplete="off" placeholder="abc123def456" data-testid="gateway-setting-guardrailIdentifier" onChange={(event) => setSettings((current) => ({ ...current, guardrailIdentifier: event.target.value }))} />
          </label>
          <label className={LABEL}>Guardrail version
            <DenInput className={`mt-1.5 ${MONO_INPUT}`} value={settings.guardrailVersion ?? ""} autoComplete="off" placeholder="1 or DRAFT" data-testid="gateway-setting-guardrailVersion" onChange={(event) => setSettings((current) => ({ ...current, guardrailVersion: event.target.value }))} />
          </label>
          <p className="mt-3 text-xs text-[var(--dls-text-secondary)]">Filters prompts and replies. Find the ID in <Link href="https://console.aws.amazon.com/bedrock/home#/guardrails" target="_blank" rel="noopener noreferrer" className="underline">AWS Bedrock → Guardrails</Link>; leave both fields empty for no guardrail.</p>
          <details className="mt-3 text-xs text-[var(--dls-text-secondary)]">
            <summary className="cursor-pointer">Guardrail setup</summary>
            <p className="mt-2">AWS credentials need permission to apply the guardrail.</p>
            <p className="mt-2">The guardrail applies to supported Bedrock calls. Models that use Mantle are detected automatically; Mantle and other unsupported calls are refused when a guardrail is set.</p>
          </details>
        </div> : null}
        {invalidatesCredentials ? <label className="mt-3 flex items-center gap-3"><DenSwitch checked={rotationAcknowledged} onChange={setRotationAcknowledged} aria-label="Confirm credential invalidation" /><span>Revoke this set’s credentials and pending sign-ins on save; members must reconnect.</span></label> : null}
        {credentialMode === "member" && signInMethod === "aws_sso" ? (
          <>
            {AWS_SSO_FIELDS.map((field) => (
              <label key={field.key} className={LABEL}>{field.label}
                <DenInput className={`mt-1.5 ${MONO_INPUT}`} data-testid={`gateway-aws-sso-${field.key}`} value={awsSso[field.key]} autoComplete="off" placeholder={field.placeholder}
                  onChange={(event) => { const value = event.target.value; setAwsSso((current) => ({ ...current, [field.key]: value })); setRotationAcknowledged(false); }} />
              </label>
            ))}
            <PublicPart path="dashboard.gateway.editor.credentials.instructions" value={{ label: "Read setup instructions" }}>
              {({ label }) => <Link href={MEMBER_SIGN_IN_DOC_URLS.aws_sso} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm", className: "mt-3 w-fit" })}>{label}</Link>}
            </PublicPart>
          </>
        ) : credentialMode === "member" ? (
          <>
            {provider?.oauthCallbackUrl ? <div className="flex flex-wrap items-center gap-3 border-b border-[var(--dls-border)] py-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1"><p className="text-sm font-medium">{signInMethod === "microsoft" ? "Redirect URI" : "OAuth callback URL"}</p><code className="break-all text-xs text-[var(--dls-text-secondary)]">{provider.oauthCallbackUrl}</code></div>
              <DenButton size="sm" variant="secondary" onClick={() => {
                const callback = provider.oauthCallbackUrl;
                if (!callback) return;
                if (!navigator.clipboard) { setSaveError("Clipboard access is unavailable. Select and copy the displayed URL manually."); return; }
                void navigator.clipboard.writeText(callback).then(() => setCallbackCopied(true)).catch(() => setSaveError("Could not copy the callback. Select and copy the displayed URL manually."));
              }}>{callbackCopied ? "Callback copied" : "Copy callback URL"}</DenButton>
            </div> : <DenNotice className="mt-3" tone="neutral" message={provider ? "Callback unavailable. Ask your deployment administrator to configure the public Den API origin." : signInMethod === "microsoft"
              ? "Save this provider to get its exact redirect URI, then add it to your Entra app registration as a Web redirect URI before members connect."
              : "Save this provider to obtain its exact OAuth callback URL, then register it in your Google Web OAuth client before members connect."} />}
            {signInMethod === "microsoft" ? <label className={LABEL}>Directory (tenant) ID<DenInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-oauth-tenant-id" value={oauthTenantId} autoComplete="off" placeholder="00000000-0000-0000-0000-000000000000" onChange={(event) => { setOauthTenantId(event.target.value); setRotationAcknowledged(false); }} /></label> : null}
            <label className={LABEL}>{signInMethod === "microsoft" ? "Application (client) ID" : "OAuth client ID"}<DenInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-oauth-client-id" value={oauthClientId} autoComplete="off" onChange={(event) => { setOauthClientId(event.target.value); setRotationAcknowledged(false); }} /></label>
            <label className={LABEL}>{signInMethod === "microsoft" ? "Client secret" : "OAuth client secret"} {configuredSet?.hasOauthClientSecret ? "(configured)" : ""}<DenSecretInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-oauth-client-secret" value={oauthClientSecret} autoComplete="new-password" onChange={(value) => { setOauthClientSecret(value); setRotationAcknowledged(false); }} saved={configuredSet?.hasOauthClientSecret === true} replaceTestId="gateway-oauth-client-secret-replace" /></label>
            <PublicPart path="dashboard.gateway.editor.credentials.instructions" value={{ label: "Read setup instructions" }}>
              {({ label }) => <Link href={MEMBER_SIGN_IN_DOC_URLS[signInMethod ?? "google"]} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm", className: "mt-3 w-fit" })}>{label}</Link>}
            </PublicPart>
          </>
        ) : usingFederation ? (
          <>
            {needsExternalId ? externalIdError
              ? <DenNotice tone="error" presentation="inline" message={externalIdError} className="mt-3" action={
                <PublicPart path="dashboard.gateway.editor.credentials.retry" value={{ label: "Retry" }}>
                  {({ label }) => <DenButton size="sm" variant="secondary" onClick={() => setExternalIdAttempt((attempt) => attempt + 1)}>{label}</DenButton>}
                </PublicPart>
              } />
              : <p className="mt-3 text-sm">Creating the external ID…</p> : null}
            {bedrock && roleExternalId ? <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span>Required external ID</span>
              <code data-testid="gateway-role-external-id" className="break-all">{roleExternalId}</code>
              <DenButton variant="secondary" size="sm" onClick={() => {
                if (!navigator.clipboard) { setSaveError("Clipboard access is unavailable. Select and copy the external ID manually."); return; }
                void navigator.clipboard.writeText(roleExternalId).then(() => setExternalIdCopied(true)).catch(() => setSaveError("Could not copy the external ID. Select and copy it manually."));
              }}>{externalIdCopied ? "External ID copied" : "Copy external ID"}</DenButton>
            </div> : null}
            <label className={LABEL}>{bedrock ? "Role ARN" : "Federated service account email"}
              <DenInput data-testid="gateway-federated-target" className={`mt-1.5 ${MONO_INPUT}`} value={federationTarget} onChange={event => setFederationTarget(event.target.value)} placeholder={provider?.credentials?.some(row => row.credentialSetId === configuredSet?.id && row.kind === formInput.federation?.kind && row.status === "active") ? "Enter a replacement to change the saved target" : bedrock ? "arn:aws:iam::123456789012:role/BedrockInference" : "inference@project.iam.gserviceaccount.com"} />
            </label>
            <PublicPart path="dashboard.gateway.editor.credentials.instructions" value={{ label: "Federation setup instructions" }}>
              {({ label }) => <Link href={MEMBER_SIGN_IN_DOC_URLS[bedrock ? "aws_sso" : "google"]} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm underline">{label}</Link>}
            </PublicPart>
          </>
        ) : vertex ? (
          <label className={LABEL}>Service account JSON<DenSecretInput multiline className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-service-account" value={serviceAccountJson} onChange={setServiceAccountJson} saved={configuredSet?.configured === true} placeholder="Paste the key file" replaceTestId="gateway-service-account-replace" /></label>
        ) : bedrock ? (
          <>
            {reusableKeyProviders.length ? (
              <div className="mt-3 flex items-center gap-3">
                <span className="min-w-0 flex-1 text-[13px] text-gray-900">{reuseSource ? `Using the AWS keys saved for ${reuseSource.name}` : "Use AWS keys you already saved"}</span>
                <DenSwitch checked={reuseSource !== null} aria-label="Use saved AWS keys" testId="gateway-aws-reuse-keys"
                  onChange={(checked) => { setReuseKeysFrom(checked ? reusableKeyProviders[0]?.id ?? null : null); setAwsKeys(EMPTY_AWS_KEYS); }} />
              </div>
            ) : null}
            {reuseSource && reusableKeyProviders.length > 1 ? (
              <div className="mt-2 w-[280px]">
                <DenCombobox ariaLabel="Saved AWS keys" value={reuseSource.id} options={reusableKeyProviders.map((entry) => ({ value: entry.id, label: entry.name }))}
                  placeholder="Choose a provider…" searchPlaceholder="Search providers" emptyLabel="No saved keys" onChange={setReuseKeysFrom} />
              </div>
            ) : null}
            {reuseSource ? null : <>
            <label className={LABEL}>Access key ID<DenInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-aws-access-key-id" value={awsKeys.accessKeyId} autoComplete="off" onChange={(event) => setAwsKeys((current) => ({ ...current, accessKeyId: event.target.value }))} placeholder={configuredSet?.configured ? "Saved — enter replacement keys to change them" : "AKIA…"} /></label>
            <label className={LABEL}>Secret access key<DenSecretInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-aws-secret-access-key" value={awsKeys.secretAccessKey} autoComplete="new-password" onChange={(value) => setAwsKeys((current) => ({ ...current, secretAccessKey: value }))} /></label>
            <label className={LABEL}>Session token (optional)<DenSecretInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-aws-session-token" value={awsKeys.sessionToken} autoComplete="new-password" onChange={(value) => setAwsKeys((current) => ({ ...current, sessionToken: value }))} /></label>
            </>}
          </>
        ) : envNames.length > 1 ? (
          envNames.map((envName) => (
            <label key={envName} className={LABEL}>{envName}<DenSecretInput className={`mt-1.5 ${MONO_INPUT}`} autoComplete="new-password" value={apiKeyValues[envName] ?? ""} onChange={(value) => setApiKeyValues((current) => ({ ...current, [envName]: value }))} /></label>
          ))
        ) : provider && separateKeys.length && separateKeys.some(set => set.id === configuredSet?.id) ? (
          separateKeys.map(set => <PublicPart key={set.id} path="dashboard.gateway.editor.credentials.shared" value={{ named: separateKeys.length > 1 }}>
            <GatewayKeyReplacement providerId={provider.id} set={set} reload={reload} named={separateKeys.length > 1}
              onEditingChange={editing => setEditingSet(editing ? set.id : null)}
              disabled={saving || busy || (editingSet !== null && editingSet !== set.id)} />
          </PublicPart>)
        ) : (
          <label className={LABEL}>
            API key
            <DenSecretInput className={`mt-1.5 ${MONO_INPUT}`} data-testid="gateway-provider-api-key" autoComplete="new-password"
              value={apiKey} onChange={setApiKey} placeholder="Paste the key"
              saved={keySaved}
              replacing={replacingKey} onReplacingChange={setReplacingKey} replaceTestId="gateway-provider-replace-key" />
          </label>
        )}
      </section>

      <section className={`${CARD} mt-3 scroll-mt-20`} aria-labelledby="gateway-access-heading" ref={accessSection}>
        <PublicPart path="dashboard.gateway.editor.access.heading" value={{}}>
          <h2 id="gateway-access-heading" className={CARD_TITLE}>{focused ? `Who can use ${displayName}?` : "Who can use it"}</h2>
        </PublicPart>
        <div className="mt-3 flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><Globe className="h-4 w-4" aria-hidden="true" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-gray-900">{focused && orgContext ? `Everyone at ${orgContext.organization.name}` : "Everyone in the organization"}</span>
            <span className="block text-[12px] text-gray-500">{access.allMembers ? "All organization members can use these models." : "Only people and teams you add below can use these models."}</span>
          </span>
          <DenSwitch checked={access.allMembers} aria-label="Everyone in the organization" data-testid="gateway-access-all-members"
            onChange={(checked) => setAccess((current) => ({ ...current, allMembers: checked, ...(checked ? { teamIds: [], memberIds: [] } : {}) }))} />
        </div>
        {!access.allMembers ? (
          <ul className="mt-3 divide-y divide-gray-100 border-t border-gray-100">
            {access.teamIds.map((teamId) => {
              const team = teams.find((entry) => entry.id === teamId);
              return (
                <li key={teamId} className="flex items-center gap-3 py-2.5" data-testid="gateway-access-row">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><Users className="h-4 w-4" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-gray-900">{team?.name ?? "Team"}</span>
                    <span className="block text-[12px] text-gray-500">{team ? `${team.memberIds.length} members, future members included` : teamId}</span>
                  </span>
                  <span className="text-[11px] text-gray-400">{grantMeta({ type: "team", teamId })}</span>
                  <DenButton size="sm" variant="secondary" type="button" disabled={saving} aria-label={`Remove access for ${team?.name ?? "team"}`} onClick={() => setRemovingAccess({ type: "team", id: teamId, name: team?.name ?? "this team" })}>Remove</DenButton>
                </li>
              );
            })}
            {access.memberIds.map((memberId) => {
              const member = members.find((entry) => entry.id === memberId);
              return (
                <li key={memberId} className="flex items-center gap-3 py-2.5" data-testid="gateway-access-row">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><User className="h-4 w-4" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-gray-900">{member?.user.name ?? "Person"}</span>
                    <span className="block text-[12px] text-gray-500">{member?.user.email ?? memberId}</span>
                  </span>
                  <span className="text-[11px] text-gray-400">{grantMeta({ type: "member", memberId })}</span>
                  <DenButton size="sm" variant="secondary" type="button" disabled={saving} aria-label={`Remove access for ${member?.user.name ?? "person"}`} onClick={() => setRemovingAccess({ type: "member", id: memberId, name: member?.user.name ?? "this person" })}>Remove</DenButton>
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <DenButton size="sm" variant="secondary" icon={Plus} type="button" disabled={saving} data-testid="gateway-access-add-person" onClick={() => setAdding(adding === "person" ? null : "person")}>Add person</DenButton>
          <DenButton size="sm" variant="secondary" icon={Plus} type="button" disabled={saving} data-testid="gateway-access-add-team" onClick={() => setAdding(adding === "team" ? null : "team")}>Add team</DenButton>
          {adding ? (
            <div className="w-[280px]">
              <DenCombobox ariaLabel={adding === "team" ? "Team" : "Person"} value="" options={adding === "team" ? teamOptions : memberOptions}
                placeholder={adding === "team" ? "Choose a team…" : "Choose a person…"} searchPlaceholder={adding === "team" ? "Search teams" : "Search people"} emptyLabel={adding === "team" ? "No teams to add" : "No people to add"}
                onChange={(id) => {
                  setAccess((current) => ({ ...current, allMembers: false, ...(adding === "team" ? { teamIds: [...current.teamIds, id] } : { memberIds: [...current.memberIds, id] }) }));
                  setAdding(null);
                }} />
            </div>
          ) : null}
        </div>
        {focused && !access.allMembers ? (
          <div className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground" aria-live="polite" data-testid="gateway-effective-access">
            {included.length ? <><p className="font-medium text-foreground">{included.length} {included.length === 1 ? "person" : "people"} will have access</p>
              <p className="mt-1">{included.map((member) => member.user.name || member.user.email).join(", ")}</p></> : <p>No one selected. Add a person or team to give them access.</p>}
            {selectedTeams.length ? <p className="mt-1">New members of selected teams get access automatically.</p> : null}
          </div>
        ) : null}
      </section>

      <ConfirmDialog
        confirm={removingAccess ? {
          title: `Remove access for ${removingAccess.name}?`,
          description: `${removingAccess.type === "team" ? `Members of ${removingAccess.name}` : removingAccess.name} will lose this direct access to ${displayName} when you save. Access granted another way stays unchanged. You can add them back.`,
          action: "Remove access",
        } : null}
        destructive
        onClose={() => setRemovingAccess(null)}
        onConfirm={() => {
          if (!removingAccess) return;
          const removal = removingAccess;
          setAccess((current) => ({ ...current, ...(removal.type === "team" ? { teamIds: current.teamIds.filter((id) => id !== removal.id) } : { memberIds: current.memberIds.filter((id) => id !== removal.id) }) }));
        }}
      />

      <section className={`${CARD} mt-3`} aria-labelledby="gateway-models-heading" aria-busy={catalogBusy}>
        <PublicPart path="dashboard.gateway.models.heading" value={{ label: "Models" }}>
          {({ label }) => <h2 id="gateway-models-heading" className={CARD_TITLE}>{label}</h2>}
        </PublicPart>
        {catalogError ? <div data-testid="gateway-models-error"><DenNotice tone="error" presentation="inline" message={catalogError} className="mt-3" action={retryModels} /></div> : null}
        {!catalogBusy && !catalogError && detail && !models.length ? <div data-testid="gateway-models-empty"><DenNotice tone="neutral" presentation="inline" message="No models are available in this provider's catalog." className="mt-3" action={retryModels} /></div> : null}
        <GatewayModelScopePicker allLabel={`All ${displayName} models`} allowAll={allowAllModels} onAllowAll={() => setAllowAllModels(true)}
          onPick={() => { setAllowAllModels(false); if (!provider) setModelIds([]); }}
          models={scopeModels} selected={modelIds} onSelectedChange={setModelIds} loading={catalogBusy} unavailable={Boolean(catalogError)}
          icon={() => <DenBrandMark name={displayName} simpleIconSlug={getProviderIconSlug(providerId)} serviceUrl={detail?.doc ?? null} className="h-5 w-5 rounded-[5px]" imageClassName="h-3 w-3" />} />
      </section>

      {testRequired && providerTest?.state === "done" ? (
        <div data-testid="gateway-provider-test-result">
          <DenNotice className="mt-3" tone={providerTest.result.ok ? "success" : "error"}
            message={providerTest.result.ok ? `${displayName} answered a test prompt from ${models.find((model) => model.id === providerTest.result.model)?.name ?? providerTest.result.model}. You can add it now.` : providerTest.result.message} />
        </div>
      ) : null}

      <DenStickyActionBar summary={
        <PublicPart path="dashboard.gateway.editor.summary" value={{}}>
          <span>{allowAllModels ? `All ${displayName} models` : `${modelIds.length} ${modelIds.length === 1 ? "model" : "models"}`} · {access.allMembers ? "everyone" : `${access.teamIds.length + access.memberIds.length} teams or people`}{provider?.updatedAt ? ` · saved ${formatProviderTimestamp(provider.updatedAt)}` : ""}</span>
        </PublicPart>
      }>
        {provider ? (
          <AlertDialog.Root open={confirmDelete && !reauthDialogOpen} onOpenChange={(open) => { if (saving) return; setConfirmDelete(open); if (open) setSaveError(null); else removalLimits.reset(); }}>
            <AlertDialog.Trigger disabled={saving} className={buttonVariants({ variant: "secondary" })} data-testid="gateway-provider-remove">Remove</AlertDialog.Trigger>
            <AlertDialog.Portal>
              <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
              <AlertDialog.Popup initialFocus={cancelDeleteRef} aria-busy={saving} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none">
                <AlertDialog.Title className="text-[15px] font-medium text-gray-950">Remove {provider.name}?</AlertDialog.Title>
                <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-gray-600">People lose these models the next time they open OpenWork. This cannot be undone.</AlertDialog.Description>
                <ProviderRemovalUsageLimits providerName={provider.name} usageLimits={removalLimits.usageLimits} targets={removalLimits.targets} choice={removalLimits.choice} onChange={removalLimits.setChoice} disabled={saving} />
                {saveError ? <DenNotice className="mt-4" tone="error" message={saveError} /> : null}
                <div className="mt-5 flex justify-end gap-2">
                  <AlertDialog.Close ref={cancelDeleteRef} disabled={saving} className={buttonVariants({ variant: "secondary" })}>Cancel</AlertDialog.Close>
                  <DenButton variant="destructive" loading={saving} onClick={() => void remove()}>Remove provider</DenButton>
                </div>
              </AlertDialog.Popup>
            </AlertDialog.Portal>
          </AlertDialog.Root>
        ) : (
          <Link href={getAiGatewayProvidersRoute(orgSlug)} className={buttonVariants({ variant: "secondary" })}>Cancel</Link>
        )}
        {testRequired && !testPassed ? (
          <DenButton data-testid="gateway-provider-test" loading={providerTest?.state === "running"} disabled={catalogBusy || saving} onClick={() => void testProvider()}>{`Test ${displayName}`}</DenButton>
        ) : (
          <PublicPart path="dashboard.gateway.editor.save" value={{ saving, disabled: Boolean(editingSet) || saving }}>
            <DenButton data-testid="gateway-provider-save" disabled={Boolean(editingSet)} loading={saving} onClick={() => void save()}>{provider ? "Save changes" : `Add ${displayName}`}</DenButton>
          </PublicPart>
        )}
      </DenStickyActionBar>
    </div>
  );
}
