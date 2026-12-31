import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleCheck, Lock } from "lucide-react";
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
import { PublicPart } from "@openwork/ui/modules";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import { ProviderChoice as ProviderChoiceRow, providerChoiceClass } from "@/react-app/design-system/provider-choice";
import { DenReauthNotice } from "../domains/cloud/den-reauth-notice";
import { CloudSessionProvider } from "../domains/settings/cloud/cloud-session-provider";
import { useDenSession } from "../domains/settings/cloud/use-den-session";
import { DenSignedOutPanel } from "../domains/settings/pages/cloud-account-view";
import { shareLockedLine, type SharedProviderArrival } from "../domains/settings/provider-share/device-provider-share";
import { availableProviders, type ProviderChoice } from "../domains/settings/provider-share/provider-choices";

export type ProviderAudienceActions = {
  startOnTeam: boolean;
  signIn?: ReactNode;
  teamReturnPath: string;
  onAccount: () => void;
  onLocalModels?: () => void;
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
  const [selected, select] = useState<ProviderChoice | null>(null);
  const [query, search] = useState("");
  const [all, expand] = useState(false);
  const [busy, setBusy] = useState(false);
  const canCheck = auth.isSignedIn && !!orgId && !!org && !!auth.user && !!authToken;
  const hasPersonal = props.personal.length > 0 || Boolean(props.onLocalModels);
  const [wantsTeam, setTeam] = useState(props.startOnTeam);
  const bothScopes = canCheck && hasPersonal;
  const team = wantsTeam || (canCheck && !hasPersonal);
  const catalog = useQuery({
    queryKey: ["den", "team-provider-catalog", baseUrl, apiBaseUrl, orgId, auth.user?.id],
    queryFn: () => {
      if (!orgId) throw new Error("Choose an organization first.");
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
          p.status === "shareable" && props.allowed(p.providerId) ? [{ id: p.providerId, name: p.name, detail: "API key" }] : [],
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
            <DialogTitle className="mb-4 flex items-center gap-1 pr-8 leading-snug">
              {team && !auth.isSignedIn ? (
                <PublicPart path="connections.provider.back" value={{ label: "Back to providers", Icon: ArrowLeft, disabled: false }}>
                  {({ label, Icon }) => <Button variant="ghost" size="icon-sm" className="-ms-2" aria-label={label} onClick={() => setTeam(false)}><Icon /></Button>}
                </PublicPart>
              ) : null}
              Add a provider
            </DialogTitle>
            {bothScopes ? (
              <Tabs
                className="mb-4"
                value={team ? "team" : "personal"}
                onValueChange={(value) => {
                  setTeam(value === "team");
                  select(null);
                  search("");
                  expand(false);
                }}
              >
                <TabsList aria-label="Who can use this provider?" className="h-9! w-full max-w-72 rounded-lg bg-secondary p-0.5">
                  <PublicPart path="connections.provider.scope" value={{ scope: "personal", label: "Personal" }}>{({ label }) => <TabsTrigger value="personal" className="data-active:shadow-sm">{label}</TabsTrigger>}</PublicPart>
                  <PublicPart path="connections.provider.scope" value={{ scope: "organization", label: "Organization" }}>{({ label }) => <TabsTrigger value="team" className="data-active:shadow-sm">{label}</TabsTrigger>}</PublicPart>
                </TabsList>
              </Tabs>
            ) : null}
            {!team && props.error ? (
              <p role="alert" className="mt-3 text-destructive">
                {props.error}
              </p>
            ) : null}
            {ready ? (
              <>
                <Command items={choices.items} value={query} onValueChange={search} filter={null}>
                  <div className="rounded-lg border border-border focus-within:border-ring">
                    <CommandInput type="search" aria-label="Search providers" placeholder="Search providers" />
                  </div>
                  <CommandList className="mt-2 min-h-0 overflow-y-auto not-empty:p-0">
                    {(provider: ProviderChoice) => (
                      <CommandItem
                        key={provider.id}
                        value={provider.id}
                        aria-label={provider.name}
                        aria-description={provider.detail}
                        className={`${providerChoiceClass} min-h-11 sm:min-h-11`}
                        onClick={() => (team ? select(provider) : props.onPersonal(provider.id))}
                      >
                        <ProviderChoiceRow providerId={provider.id} name={provider.name} detail={provider.detail} />
                      </CommandItem>
                    )}
                  </CommandList>
                </Command>
                {!team && props.onLocalModels && "ollama local model".includes(query.trim().toLowerCase()) ? (
                  <PublicPart path="connections.provider.picker.local" value={{}}><button type="button" className={`${providerChoiceClass} hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring`} onClick={props.onLocalModels}>
                    <ProviderChoiceRow providerId="ollama" name="Ollama" detail="This computer" />
                  </button></PublicPart>
                ) : !choices.items.length ? (
                  <p className="py-4 text-muted-foreground" role="status">
                    {query.trim() ? "No matching providers." : "No more providers available to add."}
                  </p>
                ) : null}
                {choices.more ? (
                  <PublicPart path="connections.provider.picker.all" value={{ label: "Show all providers" }}>
                    {({ label }) => <Button variant="ghost" className="mt-1 h-9 justify-start rounded-lg px-2 font-normal text-muted-foreground" onClick={() => expand(true)}>{label}</Button>}
                  </PublicPart>
                ) : null}
                {team && (all || !choices.items.length) ? (
                  <Button variant="link" onClick={() => manage(baseUrl, "gatewayProviders", close)}>
                    Advanced setup in AI Gateway
                  </Button>
                ) : null}
                {!team && !auth.isSignedIn && auth.status === "signed_out" ? (
                  <PublicPart path="connections.provider.picker.organization" value={{ label: "Sign in to add one for your organization" }}>
                    {({ label }) => <Button variant="link" className="mt-3 h-auto justify-start p-0 px-2 font-normal text-muted-foreground" onClick={() => setTeam(true)}>{label}</Button>}
                  </PublicPart>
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
                Choose an organization
              </Button>
            ) : catalog.isPending ? (
              <p role="status" className="mt-4 text-muted-foreground">
                Checking access…
              </p>
            ) : catalog.isError ? (
              <div className="mt-4" role="alert">
                Couldn’t load providers for {org}.{" "}
                <Button variant="link" onClick={() => void catalog.refetch()}>
                  Try again
                </Button>
              </div>
            ) : (
              <p className="mt-4 flex items-center gap-2 text-muted-foreground">
                <Lock className="size-4 shrink-0" />
                {options?.blocker === "gateway_unavailable"
                  ? "Your administrator needs to set up AI Gateway first."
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
      return "The provider rejected this key. Paste a valid key and try again.";
    case "provider_permission_denied":
    case "model_not_found":
      return "This key can’t use that model. Choose another model and paste the key again.";
    case "insufficient_credit":
      return "The account has no credit left. Check billing with your provider.";
    case "rate_limited":
      return "Too many requests. Wait a few minutes before testing again.";
    default:
      return "Couldn’t verify the connection. Nothing was saved. Try again or choose a different model.";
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
      setError("Your account or organization changed. Close this window and start again.");
      return;
    }
    const testing = step === "test";
    if (!testing && !testedModel) return;
    const key = testing ? field.current?.take().trim() : testedKey.current;
    if (!key) return setError("Enter an API key.");
    setError("");
    setBusy(true);
    try {
      if (testing) {
        if (!model) return;
        await client.testTeamProvider(orgId, provider.id, model.id, key);
        if (!isDenSessionSnapshotCurrent(initial)) {
          setError("Your account changed. Close this window and start again.");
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
          ? "All supported models"
          : selection.length === 1
            ? (models.find((item) => item.id === selection[0])?.name ?? "1 model")
            : `${selection.length} models`;
      toast.success(`${provider.name} added`, {
        description: `${modelLabel} shared with ${audience.orgWide ? `everyone at ${org}` : libraryAudienceName(audience)}.`,
      });
      if (!access.includesMe) return;
      const pending = () => {
        if (isDenSessionSnapshotCurrent(initial))
          toast.info("Provider added. Sync your organization’s providers to check availability on this device.");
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
        setError(`${org} already has this provider.`);
      } else if (cause instanceof DenApiError && cause.status === 403) {
        reset();
        setError("Ask your administrator to add this provider.");
      } else if (testing) {
        setError(providerTestError(code));
      } else {
        reset();
        setUncertain(true);
        setError("Couldn’t confirm the save. Check AI Gateway before trying again.");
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
          aria-label={testedModel ? "Change key or model" : "Back to providers"}
          onClick={testedModel ? reset : back}
        >
          <ArrowLeft />
        </Button>
        <ProviderIcon providerId={provider.id} size={20} />
        Add {provider.name}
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
            Check AI Gateway
          </Button>
        </>
      ) : verification ? (
        <DenReauthNotice
          title="Confirm your identity to add a provider"
          description="Verify in your browser, then return here to test your key."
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
                {testedModel.name} responded. Nothing has been saved yet.
              </p>
              <h3 id="provider-access" className="mb-2 mt-5 font-medium">
                Who can use {provider.name} at {org}?
              </h3>
              <div className="flex items-center justify-between gap-3 border-b border-border py-2.5">
                <label htmlFor="provider-everyone">Everyone in the organization</label>
                <Switch
                  id="provider-everyone"
                  aria-label="Everyone in the organization"
                  checked={audience.orgWide}
                  disabled={busy}
                  onCheckedChange={(orgWide) => setAudience((current) => ({ ...current, orgWide }))}
                />
              </div>
              {audience.orgWide ? (
                <p className="mt-2 text-xs text-muted-foreground">Includes all current and future members of {org}.</p>
              ) : directory.isError ? (
                <div role="alert" className="mt-2">
                  Couldn’t load teams and people.{" "}
                  <Button variant="link" onClick={() => void directory.refetch()}>
                    Try again
                  </Button>
                </div>
              ) : !directory.data ? (
                <p role="status" className="mt-3 text-muted-foreground">
                  Loading teams and people…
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
                AI Gateway stores the key encrypted. Members can’t see it. {provider.name} bills usage to the account that
                owns the key.
              </p>
            </>
          ) : (
            <>
              <SecretTextInput
                id="team-provider-key"
                label={`${provider.name} API key`}
                placeholder="Paste API key"
                handleRef={field}
                disabled={busy}
                onValueChange={(value) => {
                  setHasKey(value);
                  if (value) setError("");
                }}
              />
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">Test model</span>
                {catalog.isPending ? (
                  <span role="status">Loading models…</span>
                ) : catalog.isError ? (
                  <Button variant="outline" onClick={() => void catalog.refetch()}>
                    Retry loading models
                  </Button>
                ) : !models.length ? (
                  <span>No compatible models</span>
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
                    <SelectTrigger aria-label="Test model" className="max-w-full min-w-0 rounded-lg sm:max-w-64">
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
                Den uses your key for one short test prompt. {provider.name} may charge for it. Testing won’t save your key
                or give anyone access.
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
              Cancel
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
                    ? "Adding…"
                    : audience.orgWide
                      ? "Add for everyone"
                      : access
                        ? `Add for ${libraryAudienceName(audience)}`
                        : "Add provider"}
                </span>
              </Button>
            ) : (
              <Button key="test" disabled={!hasKey || !model || busy || catalog.isError} onClick={() => void submit("test")}>
                {busy ? "Testing…" : "Test connection"}
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
