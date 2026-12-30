/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { desktopBridge } from "@/app/lib/desktop";
import type {
  DesktopIntegrationResult,
  DesktopIntegrationStatus,
} from "@/app/lib/desktop-types";
import {
  LayoutSection,
  LayoutSectionDescription,
  LayoutSectionHeader,
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutSectionTitle,
} from "./settings-layout";

function statusDescription(status: DesktopIntegrationStatus) {
  if (status.state === "integrated") {
    return "OpenWork is in your application launcher and handles openwork:// browser callbacks.";
  }
  if (status.state === "managed_externally") {
    return "This AppImage is integrated by another app. OpenWork will leave its launcher untouched.";
  }
  if (status.state === "needs_repair" && status.ownership === "external") {
    return status.issues.includes("desktop-entry")
      ? "The manager-owned launcher cannot accept browser callbacks. Re-integrate this AppImage with its manager."
      : "Another app manages this AppImage. Select its launcher for OpenWork browser callbacks.";
  }
  if (status.state === "needs_repair") {
    return "The AppImage moved or its launcher, icon, or browser callback needs repair.";
  }
  return "Add this AppImage to your application launcher and enable browser sign-in callbacks.";
}

function statusLabel(status: DesktopIntegrationStatus) {
  if (status.state === "integrated") return "Integrated";
  if (status.state === "managed_externally") return "Managed by another app";
  if (status.state === "needs_repair") return "Needs repair";
  return "Not integrated";
}

export function DesktopIntegrationSection() {
  const [status, setStatus] = useState<DesktopIntegrationStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      setStatus(await desktopBridge.desktopIntegrationStatus());
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(async (action: () => Promise<DesktopIntegrationResult>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      setStatus(result.status);
      if (!result.ok) setError(result.error ?? "Desktop integration failed.");
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setBusy(false);
    }
  }, []);

  if (!status?.supported) return null;

  const externallyManaged = status.ownership === "external";
  const openworkManaged = status.ownership === "openwork";
  const managerDisabled = busy || status.issues.includes("desktop-entry");

  return (
    <LayoutSection>
      <LayoutSectionHeader>
        <PublicPart path="settings.general.preferences.desktopIntegration.heading" value={{ label: "AppImage desktop integration" }}>
          {({ label }) => <LayoutSectionTitle>{label}</LayoutSectionTitle>}
        </PublicPart>
        <LayoutSectionDescription>
          Control the launcher, icon, and openwork:// callback for this AppImage.
        </LayoutSectionDescription>
      </LayoutSectionHeader>

      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <PublicPart path="settings.general.preferences.desktopIntegration.status" value={{ needsRepair: status.state === "needs_repair" }}>
            <LayoutSectionItemTitle>{statusLabel(status)}</LayoutSectionItemTitle>
          </PublicPart>
          <LayoutSectionItemDescription>{statusDescription(status)}</LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            {status.ownership === "none" ? (
              <PublicPart path="settings.general.preferences.desktopIntegration.install" value={{ disabled: busy }}>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void run(() => desktopBridge.desktopIntegrationInstall())}
                >
                  Integrate
                </Button>
              </PublicPart>
            ) : null}
            {openworkManaged ? (
              <>
                <PublicPart path="settings.general.preferences.desktopIntegration.repair" value={{ disabled: busy }}>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(() => desktopBridge.desktopIntegrationInstall())}
                  >
                    Repair
                  </Button>
                </PublicPart>
                <PublicPart path="settings.general.preferences.desktopIntegration.remove" value={{ disabled: busy }}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(() => desktopBridge.desktopIntegrationRemove())}
                  >
                    Remove
                  </Button>
                </PublicPart>
              </>
            ) : null}
            {externallyManaged && status.state === "needs_repair" ? (
              <PublicPart path="settings.general.preferences.desktopIntegration.useManager" value={{ disabled: managerDisabled }}>
                <Button
                  size="sm"
                  disabled={managerDisabled}
                  onClick={() => void run(() => (
                    desktopBridge.desktopIntegrationInstall({ useExternalLauncher: true })
                  ))}
                >
                  Use manager launcher
                </Button>
              </PublicPart>
            ) : null}
            {externallyManaged ? (
              <PublicPart path="settings.general.preferences.desktopIntegration.recheck" value={{ label: "Recheck", disabled: busy }}>
                {({ label }) => (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>
                    {label}
                  </Button>
                )}
              </PublicPart>
            ) : null}
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        <PublicPart path="settings.general.preferences.desktopIntegration.location" value={{ format: "plain" }}>
          {({ format }) => (
            <p className={cn("break-all text-xs text-muted-foreground", format === "monospace" && "font-mono")}>
              {status.appImagePath}
            </p>
          )}
        </PublicPart>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </LayoutSectionItem>
    </LayoutSection>
  );
}
