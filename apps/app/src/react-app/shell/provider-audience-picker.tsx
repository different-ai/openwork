import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, CircleCheck, Lock, UserRound, Users } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { AudienceRecipients } from "../domains/settings/pages/library-share-page";
import { emptyLibraryAudience, libraryAudienceName } from "../domains/settings/library-sharing";
import { providerAccess, type ModelSelection } from "../domains/settings/provider-share/provider-access";
import { ProviderModelPicker } from "../domains/settings/provider-share/provider-model-picker";
import { createDenClient, DenApiError, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { usePlatform } from "@/react-app/kernel/platform";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";
import { Button } from "@/components/ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/sonner";
import type { SecretFieldHandle } from "@/components/secret-field";
import { SecretTextInput } from "@/react-app/design-system/secret-text-input";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import { DenReauthNotice } from "../domains/cloud/den-reauth-notice";
import { CloudSessionProvider } from "../domains/settings/cloud/cloud-session-provider";
import { useDenSession } from "../domains/settings/cloud/use-den-session";
import { DenSignedOutPanel } from "../domains/settings/pages/cloud-account-view";
import { shareLockedLine, type SharedProviderArrival } from "../domains/settings/provider-share/device-provider-share";
import { availableProviders, type ProviderChoice } from "../domains/settings/provider-share/provider-choices";
import { t } from "@/i18n";

export type ProviderAudienceActions = {
  startOnTeam: boolean;
  signIn?: ReactNode;
  teamReturnPath: string;
  onAccount: () => void;
  allowed: (id: string) => boolean;
  onAdded: (id: string, created: { inferenceProviderId: string; name: string }) => Promise<SharedProviderArrival>;
};

type Props = ProviderAudienceActions & {
  personal: ProviderChoice[];
  onPersonal: (id: string) => void;
  onConnected?: (providerId: string) => void;
  onClose: () => void;
  error: string | null;
};

function ChatSignIn({ returnPath }: { returnPath: string }) {
  const platform = usePlatform();
  const session = useDenSession({ developerMode: false, openLink: (url) => platform.openLink(url) });
  return <DenSignedOutPanel {...session} teamReturnPath={returnPath} />;
}

export function ProviderAudiencePicker(props: Props) {
  const manage = useOpenOrganizationPage(usePlatform().openLink);
  const auth = useDenAuth();
  const { activeOrgId: orgId, activeOrgName, baseUrl, apiBaseUrl, authToken } = readDenSettings();
  const org = activeOrgName?.trim() ?? "";
  const client = useMemo(() => createDenClient({ baseUrl, apiBaseUrl, token: authToken }), [baseUrl, apiBaseUrl, authToken]);
  const [team, setTeam] = useState(props.startOnTeam);
  const [selected, select] = useState<ProviderChoice | null>(null);
  const [query, search] = useState("");
  const [all, expand] = useState(false);
  const [busy, setBusy] = useState(false);
  const canCheck = auth.isSignedIn && !!orgId && !!org && !!auth.user && !!authToken;
  const catalog = useQuery({
    queryKey: ["den", "team-provider-catalog", baseUrl, apiBaseUrl, orgId, auth.user?.id],
    queryFn: () => {
      if (!orgId) throw new Error(t("shell.choose_an_organization_first"));
      return client.teamProviderCatalog(orgId);
    },
    enabled: team && canCheck,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const options = catalog.data;
  const choices = availableProviders(
    team
      ? (options?.providers ?? []).flatMap((p) =>
          p.status === "shareable" && props.allowed(p.providerId) ? [{ id: p.providerId, name: p.name }] : [],
        )
      : props.personal,
    query,
    all,
  );
  const ready = !team || (canCheck && !catalog.isError && options?.canShare);
  const close = () => {
    if (!busy) props.onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={!busy}
        className="flex max-h-[min(680px,90dvh)] flex-col gap-0 overflow-y-auto"
      >
        {selected && ready && orgId ? (
          <TeamProviderForm
            provider={selected}
            orgId={orgId}
            org={org}
            verify={!!options?.verificationRequired}
            busy={busy}
            setBusy={setBusy}
            back={() => select(null)}
            onClose={props.onClose}
            onAdded={props.onAdded}
            onConnected={props.onConnected}
          />
        ) : (
          <>
            <DialogTitle className="mb-5 leading-snug">{t("common.add_provider")}</DialogTitle>
            <Tabs
              value={team ? "team" : "personal"}
              onValueChange={(value) => {
                setTeam(value === "team");
                select(null);
                search("");
                expand(false);
              }}
            >
              <TabsList
                aria-label={t("shell.who_can_use_this_provider")}
                className="grid h-auto! w-full grid-cols-1 rounded-xl bg-secondary p-0.5 min-[380px]:grid-cols-[2fr_3fr]"
              >
                <TabsTrigger value="personal" className="h-8 gap-1.5 px-1.5 data-active:shadow-sm">
                  <UserRound />
                  {t("common.just_for_me")}
                </TabsTrigger>
                <TabsTrigger value="team" className="h-8 gap-1.5 px-1.5 data-active:shadow-sm">
                  <Users />
                  {t("common.my_entire_organization")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            {!team && props.error ? (
              <p role="alert" className="mt-3 text-destructive">
                {props.error}
              </p>
            ) : null}
            {ready ? (
              <>
                <p className="mb-4 mt-2 text-muted-foreground">
                  {team
                    ? t("shell.test_a_connection_for_then_choose_who", { org })
                    : t("shell.only_you_can_use_this_connection_on")}
                </p>
                <Command items={choices.items} value={query} onValueChange={search} filter={null}>
                  <div className="rounded-xl border border-border focus-within:border-ring">
                    <CommandInput type="search" aria-label={t("common.search_providers")} placeholder={t("common.search_providers")} />
                  </div>
                  <CommandList className="mt-2 min-h-0 overflow-y-auto not-empty:p-0">
                    {(provider: ProviderChoice) => (
                      <CommandItem
                        key={provider.id}
                        value={provider.id}
                        aria-label={provider.name}
                        className="min-h-11 gap-3 rounded-lg px-2 font-medium sm:min-h-11"
                        onClick={() => (team ? select(provider) : props.onPersonal(provider.id))}
                      >
                        <ProviderIcon providerId={provider.id} providerName={provider.name} size={20} />
                        <span className="min-w-0 flex-1 truncate">{provider.name}</span>
                        <ChevronRight className="size-4 text-muted-foreground" />
                      </CommandItem>
                    )}
                  </CommandList>
                </Command>
                {!choices.items.length ? (
                  <p className="py-4 text-muted-foreground" role="status">
                    {query.trim() ? t("shell.no_matching_providers") : t("shell.no_more_providers_available_to_add")}
                  </p>
                ) : null}
                {choices.more ? (
                  <Button
                    variant="ghost"
                    className="mt-2 h-10 justify-between rounded-none border-x-0 border-b-0 border-t border-border px-2 pt-2 text-muted-foreground"
                    onClick={() => expand(true)}
                  >
                    {t("common.all_providers")}
                    <ChevronRight />
                  </Button>
                ) : null}
                {team && (all || !choices.items.length) ? (
                  <Button variant="link" onClick={() => manage(baseUrl, "gatewayProviders", close)}>
                    {t("shell.advanced_setup_in_ai_gateway")}
                  </Button>
                ) : null}
              </>
            ) : !auth.isSignedIn ? (
              <div className="mt-4">
                {props.signIn ?? (
                  <CloudSessionProvider>
                    <ChatSignIn returnPath={props.teamReturnPath} />
                  </CloudSessionProvider>
                )}
              </div>
            ) : !canCheck ? (
              <Button
                variant="outline"
                className="mt-5"
                onClick={() => {
                  close();
                  props.onAccount();
                }}
              >
                {t("shell.choose_an_organization")}
              </Button>
            ) : catalog.isPending ? (
              <p role="status" className="mt-4 text-muted-foreground">
                {t("shell.checking_access")}
              </p>
            ) : catalog.isError ? (
              <div className="mt-4" role="alert">
                {t("shell.couldnt_load_providers_for", { org })}{" "}
                <Button variant="link" onClick={() => void catalog.refetch()}>
                  {t("common.try_again")}
                </Button>
              </div>
            ) : (
              <p className="mt-4 flex items-center gap-2 text-muted-foreground">
                <Lock className="size-4 shrink-0" />
                {options?.blocker === "gateway_unavailable"
                  ? t("shell.your_administrator_needs_to_set_up_ai")
                  : shareLockedLine(options?.managerName ?? null, org)}
              </p>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function providerTestError(code: string | null) {
  switch (code) {
    case "invalid_credential":
    case "provider_authentication_failed":
      return t("shell.the_provider_rejected_this_key_paste_a");
    case "provider_permission_denied":
    case "model_not_found":
      return t("shell.this_key_cant_use_that_model_choose");
    case "insufficient_credit":
      return t("shell.the_account_has_no_credit_left_check");
    case "rate_limited":
      return t("shell.too_many_requests_wait_a_few_minutes");
    default:
      return t("shell.couldnt_verify_the_connection_nothing_was");
  }
}

function TeamProviderForm({
  provider,
  orgId,
  org,
  busy,
  setBusy,
  back,
  verify,
  onAdded,
  onConnected,
  onClose,
}: Pick<Props, "onAdded" | "onConnected" | "onClose"> & {
  provider: ProviderChoice;
  orgId: string;
  org: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  back: () => void;
  verify: boolean;
}) {
  const cache = useQueryClient();
  const [initial, setInitial] = useState(readDenSettings);
  const [verification, setVerification] = useState(verify);
  const [hasKey, setHasKey] = useState(false);
  const [error, setError] = useState("");
  const manage = useOpenOrganizationPage(usePlatform().openLink);
  const field = useRef<SecretFieldHandle>(null);
  const testedKey = useRef<string | null>(null);
  const [testedModel, setTestedModel] = useState<{ id: string; name: string } | null>(null);
  const [selectedModel, setSelectedModel] = useState("");
  const [audience, setAudience] = useState(emptyLibraryAudience);
  const [selection, setSelection] = useState<ModelSelection>([]);
  const auth = useDenAuth();
  const [uncertain, setUncertain] = useState(false);
  const client = useMemo(
    () => createDenClient({ baseUrl: initial.baseUrl, apiBaseUrl: initial.apiBaseUrl, token: initial.authToken }),
    [initial],
  );
  const catalog = useQuery({
    queryKey: ["den", "provider-test-models", initial.baseUrl, initial.apiBaseUrl, orgId, provider.id],
    queryFn: () => client.providerTestModels(orgId, provider.id),
    enabled: !verification,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const directory = useQuery({
    queryKey: ["den", "provider-directory", initial.baseUrl, initial.apiBaseUrl, orgId, auth.user?.id],
    queryFn: () => client.getLibraryOrgDirectory(orgId),
    enabled: !!testedModel,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const access = providerAccess(audience, selection, directory.isError ? undefined : directory.data);
  const models = catalog.data ?? [];
  const model = selectedModel ? models.find((entry) => entry.id === selectedModel) : models[0];
  const reset = () => {
    testedKey.current = null;
    setAudience(emptyLibraryAudience);
    setSelection([]);
    setTestedModel(null);
    setError("");
  };
  const submit = async (step: "test" | "save") => {
    if (busy || verification || uncertain) return;
    if (!isDenSessionSnapshotCurrent(initial) || initial.activeOrgId !== orgId || !initial.authToken) {
      setError(t("shell.your_account_or_organization_changed_close"));
      return;
    }
    const testing = step === "test";
    if (!testing && !testedModel) return;
    const key = testing ? field.current?.take().trim() : testedKey.current;
    if (!key) return setError(t("shell.enter_an_api_key"));
    setError("");
    setBusy(true);
    try {
      if (testing) {
        if (!model) return;
        await client.testTeamProvider(orgId, provider.id, model.id, key);
        if (!isDenSessionSnapshotCurrent(initial)) {
          setError(t("shell.your_account_changed_close_this_window_and"));
          return;
        }
        testedKey.current = key;
        setTestedModel(model);
        setSelection([model.id]);
        return;
      }
      if (!access) return;
      const created = await client.addTeamProvider(orgId, provider, key, access.grants);
      testedKey.current = null;
      void cache.invalidateQueries({ queryKey: ["den", "device-share-options"] });
      void cache.invalidateQueries({ queryKey: ["den", "team-provider-catalog"], refetchType: "none" });
      if (!isDenSessionSnapshotCurrent(initial)) return;
      onClose();
      const modelLabel =
        selection === "all"
          ? t("common.all_supported_models")
          : selection.length === 1
            ? (models.find((item) => item.id === selection[0])?.name ?? t("common.1_model"))
            : t("common.models", { total: selection.length });
      toast.success(t("shell.added", { name: provider.name }), {
        description: t("shell.shared_with", { model_label: modelLabel, value: audience.orgWide ? t("shell.everyone_at", { org }) : libraryAudienceName(audience) }),
      });
      if (!access.includesMe) return;
      const pending = () => {
        if (isDenSessionSnapshotCurrent(initial))
          toast.info(t("shell.provider_added_sync_your_organizations"));
      };
      void onAdded(provider.id, created).then((result) => {
        if (result.status === "pending") pending();
      }, pending);
      onConnected?.(created.inferenceProviderId);
    } catch (cause) {
      const code = cause instanceof DenApiError ? cause.code : null;
      if (code === "reauth") {
        reset();
        setVerification(true);
      } else if (code === "already_shared") {
        reset();
        setUncertain(true);
        setError(t("shell.already_has_this_provider", { org }));
      } else if (cause instanceof DenApiError && cause.status === 403) {
        reset();
        setError(t("shell.ask_your_administrator_to_add_this_provider"));
      } else if (testing) {
        setError(providerTestError(code));
      } else {
        reset();
        setUncertain(true);
        setError(t("shell.couldnt_confirm_the_save_check_ai_gateway"));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <DialogTitle className="mb-5 flex items-center gap-2 pr-8 leading-snug">
        <Button
          disabled={busy}
          variant="ghost"
          size="icon-sm"
          className="-ml-2"
          aria-label={testedModel ? t("shell.change_key_or_model") : t("shell.back_to_providers")}
          onClick={testedModel ? reset : back}
        >
          <ArrowLeft />
        </Button>
        <ProviderIcon providerId={provider.id} size={20} />
        {t("extensions.connector_add_named", { name: provider.name })}
      </DialogTitle>
      {uncertain ? (
        <>
          <p role="alert" className="text-pretty">
            {error}
          </p>
          <Button
            className="mt-5 self-end"
            onClick={() => manage(initial.baseUrl, "gatewayProviders", onClose)}
          >
            {t("shell.check_ai_gateway")}
          </Button>
        </>
      ) : verification ? (
        <DenReauthNotice
          title={t("shell.confirm_your_identity_to_add_a_provider")}
          description={t("shell.verify_in_your_browser_then_return_here")}
          onCancel={back}
          onVerified={async (_, commitSession) => {
            commitSession();
            setInitial(readDenSettings());
            setVerification(false);
          }}
        />
      ) : (
        <>
          {testedModel ? (
            <>
              <p className="flex items-center gap-2 text-sm" role="status">
                <CircleCheck className="size-4 shrink-0 text-green-11" />
                {t("shell.responded_nothing_has_been_saved_yet", { name: testedModel.name })}
              </p>
              <h3 id="provider-access" className="mb-2 mt-5 font-medium">
                {t("shell.who_can_use_at", { name: provider.name, org })}
              </h3>
              <div className="flex items-center justify-between gap-3 border-b border-border py-2.5">
                <label htmlFor="provider-everyone">{t("common.everyone_in_the_organization")}</label>
                <Switch
                  id="provider-everyone"
                  aria-label={t("common.everyone_in_the_organization")}
                  checked={audience.orgWide}
                  disabled={busy}
                  onCheckedChange={(orgWide) => setAudience((current) => ({ ...current, orgWide }))}
                />
              </div>
              {audience.orgWide ? (
                <p className="mt-2 text-xs text-muted-foreground">{t("shell.includes_all_current_and_future_members_of", { org })}</p>
              ) : directory.isError ? (
                <div role="alert" className="mt-2">
                  {t("shell.couldnt_load_teams_and_people")}{" "}
                  <Button variant="link" onClick={() => void directory.refetch()}>
                    {t("common.try_again")}
                  </Button>
                </div>
              ) : !directory.data ? (
                <p role="status" className="mt-3 text-muted-foreground">
                  {t("shell.loading_teams_and_people")}
                </p>
              ) : (
                <AudienceRecipients
                  directory={directory.data}
                  audience={audience}
                  setAudience={setAudience}
                  busy={busy}
                  includeSelf
                />
              )}
              <ProviderModelPicker
                tested={testedModel}
                models={models}
                selection={selection}
                onChange={setSelection}
                disabled={busy}
              />
              <p className="mt-3 text-pretty text-muted-foreground">
                {t("shell.ai_gateway_stores_the_key_encrypted_members", { name: provider.name })}
              </p>
            </>
          ) : (
            <>
              <SecretTextInput
                id="team-provider-key"
                label={t("common.api_key", { name: provider.name })}
                placeholder={t("shell.paste_api_key")}
                handleRef={field}
                disabled={busy}
                onValueChange={(value) => {
                  setHasKey(value);
                  if (value) setError("");
                }}
              />
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{t("shell.test_model")}</span>
                {catalog.isPending ? (
                  <span role="status">{t("shell.loading_models")}</span>
                ) : catalog.isError ? (
                  <Button variant="outline" onClick={() => void catalog.refetch()}>
                    {t("shell.retry_loading_models")}
                  </Button>
                ) : !models.length ? (
                  <span>{t("shell.no_compatible_models")}</span>
                ) : (
                  <Select
                    items={models.map((item) => ({ value: item.id, label: item.name }))}
                    value={model?.id ?? null}
                    disabled={busy}
                    onValueChange={(id) => {
                      setSelectedModel(id ?? "");
                      setError("");
                    }}
                  >
                    <SelectTrigger aria-label={t("shell.test_model")} className="max-w-full min-w-0 rounded-lg sm:max-w-64">
                      <SelectValue className="truncate" />
                    </SelectTrigger>
                    <SelectContent>
                      {models.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <p className="mt-3 text-pretty text-muted-foreground">
                {t("shell.den_uses_your_key_for_one_short", { name: provider.name })}
              </p>
            </>
          )}
          {error ? (
            <p className="mt-2 text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            {testedModel ? (
              <Button
                key="save"
                className="min-w-0 shrink"
                data-testid="add-organization-provider"
                disabled={busy || !access}
                onClick={() => void submit("save")}
              >
                <span className="truncate">
                  {busy
                    ? t("shell.adding")
                    : audience.orgWide
                      ? t("shell.add_for_everyone")
                      : access
                        ? t("shell.add_for", { library_audience_name: libraryAudienceName(audience) })
                        : t("common.add_provider")}
                </span>
              </Button>
            ) : (
              <Button key="test" disabled={!hasKey || !model || busy || catalog.isError} onClick={() => void submit("test")}>
                {busy ? t("common.testing") : t("config.test_connection")}
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
