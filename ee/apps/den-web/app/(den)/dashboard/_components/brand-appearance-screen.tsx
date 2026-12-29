"use client";

import { PublicPart } from "@openwork/ui/modules";
import { brandAccentColorValues } from "@openwork/types/den/desktop-policies";
import { ImageUp, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { getRequestError, requestJson } from "../../_lib/den-flow";
import {
  getOrgAccessFlags,
  getManagedBrandAssetFromMetadata,
  parseOrganizationMetadata,
  permissionLockReason,
  type DenManagedBrandAsset,
  type DenOrgContext,
} from "../../_lib/den-org";
import { DenButton } from "../../_components/ui/button";
import { DenCard } from "../../_components/ui/card";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { AdvancedPageTemplate } from "./advanced-page-template";
import { EnterprisePlanNotice } from "./enterprise-plan-notice";

const BRAND_ASSET_MAX_BYTES = 2 * 1024 * 1024;

type BrandAssetKind = "logo" | "icon";

type BrandAssetDraft = {
  file: File;
  previewUrl: string;
  width: number;
  height: number;
};

async function createBrandAssetDraft(file: File, kind: BrandAssetKind): Promise<BrandAssetDraft> {
  if (file.type !== "image/png" && file.type !== "image/jpeg") throw new Error("Use a PNG or JPEG image.");
  if (file.size > BRAND_ASSET_MAX_BYTES) throw new Error("Use an image under 2 MB.");

  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error("OpenWork could not decode that image.");
  }

  const { width, height } = image;
  image.close();
  if (width > 4096 || height > 4096) throw new Error("Use an image no larger than 4096×4096 pixels.");
  if (kind === "icon") {
    if (width < 64 || height < 64) throw new Error("Use a square icon at least 64×64 pixels.");
    if (width !== height) throw new Error("Use a square image for the app icon.");
  } else {
    const aspectRatio = width / height;
    if (width < 128 || height < 32) throw new Error("Use a wordmark at least 128×32 pixels.");
    if (aspectRatio < 1.5 || aspectRatio > 8) throw new Error("Use a horizontal wordmark between 1.5:1 and 8:1.");
  }

  return { file, previewUrl: URL.createObjectURL(file), width, height };
}

function BrandAssetUploadField({
  kind,
  title,
  description,
  currentUrl,
  managedAsset,
  draft,
  clearPending,
  disabled,
  onSelect,
  onClear,
}: {
  kind: BrandAssetKind;
  title: string;
  description: string;
  currentUrl: string | null;
  managedAsset: DenManagedBrandAsset | null;
  draft: BrandAssetDraft | null;
  clearPending: boolean;
  disabled: boolean;
  onSelect: (file: File | null) => void;
  onClear: () => void;
}) {
  const inputId = `brand-${kind}-upload`;
  const previewUrl = draft?.previewUrl ?? (clearPending ? null : currentUrl);
  const dimensions = draft
    ? `${draft.width}×${draft.height}`
    : managedAsset
      ? `${managedAsset.width}×${managedAsset.height}`
      : null;

  return (
    <div className="grid min-w-0 gap-3 rounded-2xl border border-gray-200 bg-white p-4" data-testid={`brand-${kind}-asset-field`}>
      <div className="grid gap-1">
        <span className="text-[14px] font-medium text-gray-800">{title}</span>
        <span className="text-[11px] leading-5 text-gray-400">{description}</span>
      </div>
      <div className="flex min-h-28 items-center justify-center overflow-hidden rounded-xl border border-dashed border-gray-200 bg-gray-50 p-4">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={`${title} preview`}
            className={kind === "icon" ? "size-20 rounded-xl object-contain" : "max-h-20 max-w-full object-contain"}
            data-testid={`brand-${kind}-preview`}
          />
        ) : (
          <span className="text-center text-[12px] text-gray-400">Default OpenWork {kind}</span>
        )}
      </div>
      <div className="min-h-9 min-w-0 break-words text-[11px] leading-5 text-gray-500" data-testid={`brand-${kind}-status`}>
        {draft ? `Ready to upload: ${draft.file.name} · ${dimensions}` : null}
        {!draft && clearPending ? "Will restore the default after saving." : null}
        {!draft && !clearPending && managedAsset ? `Stored in this Den · ${dimensions} · version ${managedAsset.version.slice(0, 10)}` : null}
        {!draft && !clearPending && !managedAsset && currentUrl ? "Current hosted image (legacy URL). Upload a file to move it into this Den." : null}
        {!draft && !clearPending && !currentUrl ? "No custom image saved." : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <PublicPart path="dashboard.organization.appearance.asset.choose" value={{ kind, Icon: ImageUp }}>
          {({ Icon }) => <>
            <label
              htmlFor={inputId}
              className={[
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 text-[12px] font-medium text-gray-700 transition-colors hover:border-gray-300 hover:bg-gray-50",
                disabled ? "pointer-events-none opacity-60" : "",
              ].join(" ")}
            >
              <Icon size={13} aria-hidden="true" />
              {previewUrl ? "Replace image" : "Choose image"}
            </label>
            <input
              id={inputId}
              type="file"
              accept="image/png,image/jpeg"
              className="sr-only"
              disabled={disabled}
              onClick={(event) => { event.currentTarget.value = ""; }}
              onChange={(event) => onSelect(event.target.files?.item(0) ?? null)}
            />
          </>}
        </PublicPart>
        <PublicPart path="dashboard.organization.appearance.asset.clear" value={{ kind, Icon: Trash2 }}>
          {({ Icon }) => <DenButton type="button" variant="secondary" size="sm" icon={Icon} disabled={disabled || !previewUrl} onClick={onClear}>
            Clear
          </DenButton>}
        </PublicPart>
      </div>
    </div>
  );
}

export function BrandAppearanceScreen() {
  const { activeOrg, orgContext, orgBusy, orgError, mutationBusy } = useOrgDashboard();
  if ((orgBusy && !orgContext) || mutationBusy === "switch-organization" || (activeOrg && orgContext && activeOrg.id !== orgContext.organization.id)) {
    return (
      <PublicPart path="dashboard.organization.loading" value={{ page: "appearance" }}>
        <div className="mx-auto max-w-[860px] p-8 text-[14px] text-gray-500">Loading brand appearance...</div>
      </PublicPart>
    );
  }

  if (!activeOrg || !orgContext) {
    return (
      <PublicPart path="dashboard.organization.unavailable" value={{ page: "appearance" }}>
        <DenNotice message={orgError ?? "Brand appearance is not available right now."} className="m-8" />
      </PublicPart>
    );
  }

  return <BrandEditor key={JSON.stringify([activeOrg.id, orgContext.currentMember.id, orgContext.currentMember.userId])} orgContext={orgContext} />;
}

function BrandEditor({ orgContext }: { orgContext: DenOrgContext }) {
  const { mutationBusy, runReauthableAction, updateOrganizationSettings } = useOrgDashboard();
  const saveFormId = useId();
  const [appNameDraft, setAppNameDraft] = useState("");
  const [accentColorDraft, setAccentColorDraft] = useState("");
  const [logoDraft, setLogoDraft] = useState<BrandAssetDraft | null>(null);
  const [iconDraft, setIconDraft] = useState<BrandAssetDraft | null>(null);
  const [logoClearPending, setLogoClearPending] = useState(false);
  const [iconClearPending, setIconClearPending] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageSuccess, setPageSuccess] = useState<string | null>(null);

  const access = getOrgAccessFlags(
    orgContext.currentMember.role,
    orgContext.currentMember.isOwner,
    orgContext.currentMember.permissions,
  );
  const canManageBrandAppearance = access.canManageBranding;
  const metadata = parseOrganizationMetadata(orgContext.organization.metadata);
  const currentLogoUrl = typeof metadata?.brandLogoUrl === "string" ? metadata.brandLogoUrl : null;
  const currentIconUrl = typeof metadata?.brandIconUrl === "string" ? metadata.brandIconUrl : null;
  const currentLogoAsset = getManagedBrandAssetFromMetadata(orgContext.organization.metadata, "logo");
  const currentIconAsset = getManagedBrandAssetFromMetadata(orgContext.organization.metadata, "icon");

  useEffect(() => {
    const nextMetadata = parseOrganizationMetadata(orgContext.organization.metadata);
    setAppNameDraft(typeof nextMetadata?.brandAppName === "string" ? nextMetadata.brandAppName : "");
    setAccentColorDraft(typeof nextMetadata?.brandAccentColor === "string" ? nextMetadata.brandAccentColor : "");
    setLogoDraft(null);
    setIconDraft(null);
    setLogoClearPending(false);
    setIconClearPending(false);
  }, [orgContext]);

  useEffect(() => () => {
    if (logoDraft) URL.revokeObjectURL(logoDraft.previewUrl);
  }, [logoDraft]);

  useEffect(() => () => {
    if (iconDraft) URL.revokeObjectURL(iconDraft.previewUrl);
  }, [iconDraft]);

  const saveBusy = uploadBusy || mutationBusy === "update-organization-settings";
  const assetsDisabled = !canManageBrandAppearance || saveBusy;

  async function handleAssetSelection(kind: BrandAssetKind, file: File | null) {
    setPageError(null);
    if (!canManageBrandAppearance) return;
    if (!file) return;
    try {
      const draft = await createBrandAssetDraft(file, kind);
      if (kind === "logo") {
        setLogoDraft(draft);
        setLogoClearPending(false);
      } else {
        setIconDraft(draft);
        setIconClearPending(false);
      }
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not validate that image.");
    }
  }

  function handleAssetClear(kind: BrandAssetKind) {
    setPageError(null);
    if (!canManageBrandAppearance) return;
    if (kind === "logo") {
      setLogoDraft(null);
      setLogoClearPending(true);
    } else {
      setIconDraft(null);
      setIconClearPending(true);
    }
  }

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saveBusy) return;
    setPageError(null);
    setPageSuccess(null);

    if (!canManageBrandAppearance) {
      setPageError("You don't have permission to change brand appearance.");
      return;
    }

    try {
      if (logoDraft || iconDraft) {
        setUploadBusy(true);
        await runReauthableAction("upload-brand-assets", async () => {
          const body = new FormData();
          if (logoDraft) body.set("logo", logoDraft.file);
          if (iconDraft) body.set("icon", iconDraft.file);
          const { response, payload } = await requestJson("/v1/org/brand-assets", { method: "POST", body }, 30000);
          if (!response.ok) throw getRequestError(payload, response, `Could not upload brand images (${response.status}).`);
        });
      }

      await updateOrganizationSettings({
        brandAppName: appNameDraft.trim() || null,
        brandAccentColor: accentColorDraft || null,
        ...(logoClearPending ? { brandLogoUrl: null } : {}),
        ...(iconClearPending ? { brandIconUrl: null } : {}),
      });
      setPageSuccess("Brand appearance updated.");
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not update brand appearance.");
    } finally {
      setUploadBusy(false);
    }
  }

  return (
    <div data-testid="brand-appearance-screen">
      <AdvancedPageTemplate tab="brand-appearance">
        {!orgContext.entitlements.desktopPolicies ? (
          <EnterprisePlanNotice feature="White-label brand appearance" />
        ) : (
          <div className="grid gap-6">
            {pageError ? <DenNotice message={pageError} /> : null}
            {pageSuccess ? <DenNotice tone="neutral" message={pageSuccess} /> : null}

            <DenCard size="spacious" className="grid gap-6">
              <div className="grid gap-2">
                <p className="text-[12px] font-semibold uppercase tracking-[0.16em] text-violet-500">Workspace brand</p>
                <PublicPart path="dashboard.organization.appearance.heading" value={{ title: "Desktop identity" }}>
                  {({ title }) => <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-gray-900">{title}</h2>}
                </PublicPart>
                <p className="text-[14px] text-gray-500">Set the desktop application name, wordmark, app icon, and accent color.</p>
              </div>

              <div className="grid gap-5" data-testid="brand-identity-fields">
                <PublicPart path="dashboard.organization.appearance.name" value={{ label: "Application name", placeholder: "OpenWork", disabled: !canManageBrandAppearance }}>
                  {({ label, placeholder }) => <label className="grid gap-3">
                    <span className="text-[14px] font-medium text-gray-700">{label}</span>
                    <DenInput type="text" form={saveFormId} value={appNameDraft} onChange={(event) => setAppNameDraft(event.target.value)} placeholder={placeholder} maxLength={64} disabled={!canManageBrandAppearance} />
                    <span className="text-[11px] text-gray-400">The signed application identity stays OpenWork.</span>
                  </label>}
                </PublicPart>

                <PublicPart path="dashboard.organization.appearance.accent" value={{ label: "Accent color", disabled: !canManageBrandAppearance }}>
                  {({ label }) => <label className="grid gap-3">
                    <span className="text-[14px] font-medium text-gray-700">{label}</span>
                    <select form={saveFormId} value={accentColorDraft} onChange={(event) => setAccentColorDraft(event.target.value)} disabled={!canManageBrandAppearance} className="h-11 rounded-xl border border-gray-200 bg-white px-4 text-[14px] text-gray-900 outline-hidden">
                      <option value="">Default (OpenWork)</option>
                      {brandAccentColorValues.map((color) => (
                        <option key={color} value={color}>{color[0].toUpperCase() + color.slice(1)}</option>
                      ))}
                    </select>
                  </label>}
                </PublicPart>
              </div>

              <div className="grid min-w-0 gap-5 lg:grid-cols-2">
                <PublicPart path="dashboard.organization.appearance.asset" value={{ kind: "logo", title: "Wordmark", disabled: assetsDisabled }}>
                  {({ title }) => <BrandAssetUploadField
                    kind="logo" title={title} description="Horizontal PNG or JPEG, 128×32 to 4096×4096, under 2 MB."
                    currentUrl={currentLogoUrl} managedAsset={currentLogoAsset} draft={logoDraft} clearPending={logoClearPending}
                    disabled={assetsDisabled} onSelect={(file) => void handleAssetSelection("logo", file)} onClear={() => handleAssetClear("logo")}
                  />}
                </PublicPart>
                <PublicPart path="dashboard.organization.appearance.asset" value={{ kind: "icon", title: "Square app icon", disabled: assetsDisabled }}>
                  {({ title }) => <BrandAssetUploadField
                    kind="icon" title={title} description="Square PNG or JPEG, 64×64 to 4096×4096, under 2 MB."
                    currentUrl={currentIconUrl} managedAsset={currentIconAsset} draft={iconDraft} clearPending={iconClearPending}
                    disabled={assetsDisabled} onSelect={(file) => void handleAssetSelection("icon", file)} onClear={() => handleAssetClear("icon")}
                  />}
                </PublicPart>
              </div>
            </DenCard>

            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] text-gray-500">{!canManageBrandAppearance ? `Read only. ${permissionLockReason("branding.update")}` : null}</p>
              <PublicPart path="dashboard.organization.appearance.save" value={{ disabled: !canManageBrandAppearance || saveBusy }}>
                <form id={saveFormId} onSubmit={handleSave}>
                  <DenButton type="submit" loading={saveBusy} disabled={!canManageBrandAppearance}>Save brand appearance</DenButton>
                </form>
              </PublicPart>
            </div>
          </div>
        )}
      </AdvancedPageTemplate>
    </div>
  );
}
