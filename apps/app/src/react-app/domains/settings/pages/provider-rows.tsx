import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { providerRow } from "@openwork/ui/modules";
import { cn } from "@/lib/utils";
import type { LocalProviderEngineState } from "../../connections/provider-auth/local-provider-engine-state";
import type { ProviderCredentialHealth } from "../../connections/provider-auth/credential-health";
import { ProviderIcon } from "../../../design-system/provider-icon";
import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export function cleanProviderSlug(id: string | null | undefined): string | undefined {
  const slug = id?.trim().toLowerCase();
  if (!slug || /^(ipr|lpr)_/.test(slug) || /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(slug)) {
    return undefined;
  }
  return slug;
}

export function formatGatewayModelPreview(names: readonly string[]): string | null {
  const uniqueNames = [...new Set(names.map((name) => name.trim()).filter((name) => name && !/^gwm_/i.test(name)))].sort();
  if (!uniqueNames.length) return null;
  const preview = uniqueNames.slice(0, 2).join(", ");
  return uniqueNames.length > 2 ? `${preview} +${uniqueNames.length - 2}` : preview;
}

export type ProviderStatusTone = "ready" | "attention" | "neutral" | "locked" | "error";

export function ProviderTile({ providerId, name, size = "md" }: { providerId: string; name?: string; size?: "sm" | "md" }) {
  const filled = providerId === "openwork";
  return (
    <div className={cn(
      "flex shrink-0 items-center justify-center overflow-hidden border shadow-sm",
      size === "md" ? "size-10 rounded-xl" : "size-9 rounded-[11px]",
      filled ? "border-transparent bg-dls-text text-dls-surface" : "border-dls-border bg-dls-surface text-dls-text",
    )}>
      {filled
        ? <img src={resolveExtensionIconSrc("/openwork-mark.svg")} alt="" className={cn("brightness-0 invert dark:invert-0", size === "md" ? "size-5" : "size-[18px]")} />
        : <ProviderIcon providerId={providerId} providerName={name} size={size === "md" ? 20 : 18} />}
    </div>
  );
}

export function ProviderStatus({ tone, children }: { tone: ProviderStatusTone; children: ReactNode }) {
  if (tone === "attention") {
    return <span className="rounded-full bg-amber-3 px-2 py-0.5 text-xs font-medium text-amber-11">{children}</span>;
  }
  if (tone === "locked") {
    return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3" />{children}</span>;
  }
  return (
    <span className={cn(
      "inline-flex items-center gap-1.5 text-xs",
      tone === "ready" ? "text-green-11" : tone === "error" ? "text-red-11" : "text-muted-foreground",
    )}>
      <span aria-hidden className={cn(
        "size-1.5 rounded-full",
        tone === "ready" ? "bg-green-9" : tone === "error" ? "bg-red-9" : "bg-gray-8",
      )} />
      {children}
    </span>
  );
}

export function CredentialHealthStatus({ health }: { health: ProviderCredentialHealth }) {
  if (health === "rejected") return <ProviderStatus tone="attention">Key not accepted</ProviderStatus>;
  if (health === "unverified") return <ProviderStatus tone="neutral">Not checked yet</ProviderStatus>;
  return <ProviderStatus tone="ready">Ready to use</ProviderStatus>;
}

export function LocalProviderStatus({ state, organizationName, credentialHealth }: { state?: LocalProviderEngineState; organizationName?: string; credentialHealth?: ProviderCredentialHealth }) {
  if (state === "managed_by_organization") return <ProviderStatus tone="locked">{organizationName || "Your organization"} manages AI providers</ProviderStatus>;
  if (state === "not_on_engine") return <ProviderStatus tone="neutral">Not available on the new engine yet</ProviderStatus>;
  if (credentialHealth) return <CredentialHealthStatus health={credentialHealth} />;
  return <ProviderStatus tone="ready">Ready to use</ProviderStatus>;
}

export function ProviderMeta({ id, parts }: { id?: string; parts: ReadonlyArray<string | null | undefined | false> }) {
  const rest = parts.filter((part): part is string => typeof part === "string" && part.trim().length > 0);
  return (
    <div className="truncate text-xs text-muted-foreground">
      {id ? <span className="font-mono">{id}</span> : null}
      {rest.length ? `${id ? " · " : ""}${rest.join(" · ")}` : null}
    </div>
  );
}

type ProviderScope = "device" | "organization";

export function ProviderSection({ scope, audience = false, className, labelledBy, children }: {
  scope: ProviderScope;
  audience?: boolean;
  className: string;
  labelledBy?: string;
  children: ReactNode;
}) {
  return <PublicPart path="settings.providers.section" value={{ scope, audience }}>
    <PublicPart path="settings.providers.scope" active={audience} value={{ scope }}>
      <section className={className} aria-labelledby={labelledBy}>{children}</section>
    </PublicPart>
  </PublicPart>;
}

export function ProviderHeading({ scope, audience = false, className, id, children }: {
  scope: ProviderScope;
  audience?: boolean;
  className: string;
  id?: string;
  children: ReactNode;
}) {
  return <h2 id={id} className={className}>
    <PublicPart path="settings.providers.section.heading" value={{ scope, audience }}>
      {audience && typeof children === "string" ? (
        <PublicPart path="settings.providers.scope.choice" value={{ scope, label: children }}>
          {({ label }) => label}
        </PublicPart>
      ) : children}
    </PublicPart>
  </h2>;
}

export function ProviderList({ scope, children, className }: { scope: ProviderScope; children: ReactNode; className?: string }) {
  return <PublicPart path="settings.providers.list" value={{ scope }}>
    <div className={cn("overflow-hidden rounded-2xl border border-dls-border bg-dls-surface divide-y divide-dls-border", className)}>{children}</div>
  </PublicPart>;
}

export function ProviderRow(props: {
  providerId: string;
  scope: ProviderScope;
  connectionId?: string;
  modelCount?: number;
  quota?: ReactNode;
  synthetic?: boolean;
  audience?: boolean;
  iconId?: string;
  tile?: ReactNode;
  name: string;
  status?: ReactNode;
  meta?: ReactNode;
  aside?: ReactNode;
  actions?: ReactNode;
  className?: string;
  testId?: string;
}) {
  const identity = {
    providerId: props.providerId,
    scope: props.scope,
    connectionId: props.connectionId ?? null,
    synthetic: props.synthetic ?? false,
  };
  const modelCount = props.modelCount ?? null;
  const iconId = props.iconId ?? props.providerId;
  const slots = {
    tile: <PublicPart path="settings.providers.row.tile" value={{ ...identity, compact: false }}>
      {({ compact }) => props.tile ?? (props.audience
        ? <ProviderIcon providerId={iconId} providerName={props.name} size={compact ? 18 : 20} />
        : <ProviderTile providerId={iconId} name={props.name} size={compact ? "sm" : "md"} />)}
    </PublicPart>,
    status: <PublicPart path="settings.providers.row.status" value={identity}>{props.status}</PublicPart>,
    usage: <PublicPart path="settings.providers.row.usage" value={{ ...identity, modelCount, ...(props.quota ? { quota: props.quota } : {}) }}>{null}</PublicPart>,
    meta: props.meta ? <PublicPart path="settings.providers.row.meta" value={identity}>{props.meta}</PublicPart> : null,
    aside: props.aside ? <PublicPart path="settings.providers.row.aside" value={identity}>{props.aside}</PublicPart> : null,
    actions: props.actions ? <PublicPart path="settings.providers.row.actions" value={identity}>{props.actions}</PublicPart> : null,
  };
  const required: ("status" | "actions")[] = [];
  if (props.status) required.push("status");
  if (slots.actions) required.push("actions");
  return (
    <PublicPart path="settings.providers.row" required={required}
      value={{ ...identity, modelCount, audience: props.audience ?? false, label: props.name, slots }}>
      {value => providerRow({ ...value, testId: props.testId, mergeClassName: base => cn(base, props.className) })}
    </PublicPart>
  );
}

export function organizationInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const initials = (words.length > 1 ? words.slice(0, 2).map((word) => word[0]) : [...(words[0] ?? "").slice(0, 2)]).join("");
  return initials.toUpperCase() || "?";
}

export function OrganizationMark({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  return (
    <span aria-hidden className={cn(
      "inline-flex shrink-0 items-center justify-center rounded-full bg-dls-text font-semibold text-dls-surface",
      size === "md" ? "size-6 text-[10px]" : "size-5 text-[9px]",
    )}>{organizationInitials(name)}</span>
  );
}

export function ProviderSectionLabel({ id, count, children }: { id?: string; count?: number; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between px-2 pb-1 text-xs font-medium text-muted-foreground">
      <span id={id}>{children}</span>
      {count !== undefined ? <span className="tabular-nums">{count}</span> : null}
    </div>
  );
}
