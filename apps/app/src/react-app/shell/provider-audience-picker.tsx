import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Lock, UserRound, Users } from "lucide-react";
import { createDenClient, DenApiError, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { denDashboardUrl } from "@/app/lib/den-dashboard-links";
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
  const session = useDenSession({ developerMode: false, openLink: url => platform.openLink(url) });
  return <DenSignedOutPanel {...session} teamReturnPath={returnPath} />;
}

export function ProviderAudiencePicker(props: Props) {
  const platform = usePlatform();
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
            <DialogTitle className="mb-5 leading-snug">Add provider</DialogTitle>
            <Tabs
              value={team ? "team" : "personal"}
              onValueChange={(value) => {
                setTeam(value === "team");
                select(null);
                search("");
                expand(false);
              }}
            >
              <TabsList aria-label="Who can use this provider?" className="w-full rounded-xl bg-secondary p-0.5">
                <TabsTrigger value="personal" className="data-active:shadow-sm">
                  <UserRound />
                  Just for me
                </TabsTrigger>
                <TabsTrigger value="team" className="data-active:shadow-sm">
                  <Users />
                  My entire team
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
                  {team ? `Everyone at ${org} can use this provider.` : "Only you can use this connection on this device."}
                </p>
                <Command items={choices.items} value={query} onValueChange={search} filter={null}>
                  <div className="rounded-xl border border-border focus-within:border-ring">
                    <CommandInput type="search" aria-label="Search providers" placeholder="Search providers" />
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
                    {query.trim() ? "No matching providers." : "No more providers available to add."}
                  </p>
                ) : null}
                {choices.more ? (
                  <Button
                    variant="ghost"
                    className="mt-2 h-10 justify-between rounded-none border-x-0 border-b-0 border-t border-border px-2 pt-2 text-muted-foreground"
                    onClick={() => expand(true)}
                  >
                    All providers
                    <ChevronRight />
                  </Button>
                ) : null}
                {team && (all || !choices.items.length) ? (
                  <Button variant="link" onClick={() => platform.openLink(denDashboardUrl(baseUrl, "gatewayProviders"))}>
                    Advanced setup in AI Gateway
                  </Button>
                ) : null}
              </>
            ) : !auth.isSignedIn ? (
              <div className="mt-4">
                {props.signIn ?? <CloudSessionProvider><ChatSignIn returnPath={props.teamReturnPath} /></CloudSessionProvider>}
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
                Checking team access…
              </p>
            ) : catalog.isError ? (
              <div className="mt-4" role="alert">
                Couldn’t load team providers.{" "}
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
  const field = useRef<SecretFieldHandle>(null);
  const submit = async () => {
    if (busy || verification) return;
    if (
      !isDenSessionSnapshotCurrent(initial) ||
      initial.activeOrgId !== orgId ||
      !initial.authToken
    ) {
      setError("Your account or organization changed. Close this window and start again.");
      return;
    }
    const key = field.current?.take().trim();
    if (!key) return setError("Enter an API key.");
    setError("");
    setBusy(true);
    try {
      const client = createDenClient({ baseUrl: initial.baseUrl, apiBaseUrl: initial.apiBaseUrl, token: initial.authToken });
      const created = await client.addTeamProvider(orgId, provider, key);
      void cache.invalidateQueries({ queryKey: ["den", "device-share-options"] });
      void cache.invalidateQueries({ queryKey: ["den", "team-provider-catalog"], refetchType: "none" });
      if (!isDenSessionSnapshotCurrent(initial)) return;
      onClose();
      toast.success(`Added ${provider.name} for everyone at ${org}`);
      const pending = () => {
        if (isDenSessionSnapshotCurrent(initial))
          toast.info("Provider added. Sync team providers to check availability on this device.");
      };
      void onAdded(provider.id, created).then((result) => {
        if (result.status === "pending") pending();
      }, pending);
      onConnected?.(created.inferenceProviderId);
    } catch (cause) {
      const code = cause instanceof DenApiError ? cause.code : null;
      if (code === "reauth") setVerification(true);
      else if (code === "already_shared") setError(`${org} already has this provider.`);
      else if (cause instanceof DenApiError && cause.status === 403)
        setError("Ask your administrator to add this provider.");
      else setError("Couldn’t confirm the new provider. Check team providers before trying again.");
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
          aria-label="Back to providers"
          onClick={back}
        >
          <ArrowLeft />
        </Button>
        <ProviderIcon providerId={provider.id} size={20} />
        Add {provider.name}
      </DialogTitle>
      <div className="mb-5 flex flex-wrap items-center gap-2 border-y border-border py-3">
        <Users className="size-4" />
        Who can use it<span className="ml-auto text-muted-foreground">Everyone at {org}</span>
      </div>
      {verification ? (
        <DenReauthNotice
          title="Confirm your identity to add a team provider"
          description="Verify in your browser, then return here to enter the team key."
          onCancel={back}
          onVerified={async (_, commitSession) => {
            commitSession();
            setInitial(readDenSettings());
            setVerification(false);
          }}
        />
      ) : (
        <>
          <SecretTextInput
            id="team-provider-key"
            label={`${provider.name} API key`}
            placeholder="Paste API key"
            handleRef={field}
            disabled={busy}
            onValueChange={setHasKey}
          />
          <p className="mt-2 text-pretty text-muted-foreground">
            AI Gateway stores the key encrypted. Teammates can’t see it. {provider.name} bills the account that owns it for
            all team usage.
          </p>
          {error ? (
            <p className="mt-2 text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!hasKey || busy} onClick={() => void submit()}>
              {busy ? "Adding…" : "Add for my entire team"}
            </Button>
          </div>
        </>
      )}
    </>
  );
}
