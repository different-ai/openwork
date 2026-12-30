/** @jsxImportSource react */
import type { OpenworkSandboxSupportResponse } from "@/app/lib/openwork-server";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { LayoutSectionItem, LayoutSectionItemDescription, LayoutSectionItemFootnote, LayoutSectionItemHeader, LayoutSectionItemHeaderActions, LayoutSectionItemTitle } from "../settings-layout";

type SandboxSupportNoticeProps = {
  support: OpenworkSandboxSupportResponse;
  cloud: boolean;
  starting: boolean;
  failed: boolean;
  onTurnOn: () => void;
};

export function SandboxSupportNotice({ support, cloud, starting, failed, onTurnOn }: SandboxSupportNoticeProps) {
  return (
    <PublicPart path="settings.permissions.sandbox.support" value={{ failed, cloud }}>
      <div role="status" data-testid="sandbox-support" data-state={support.state}>
        <LayoutSectionItem className="gap-1 border-t border-border py-2">
          <LayoutSectionItemHeader>
            <LayoutSectionItemTitle>{support.message}</LayoutSectionItemTitle>
            {support.action ? <LayoutSectionItemDescription>{support.action}</LayoutSectionItemDescription> : null}
            {support.canTurnOn ? (
              <LayoutSectionItemHeaderActions>
                <PublicPart path="settings.permissions.sandbox.support.turnOn" value={{ disabled: starting }}>
                  <Button size="sm" data-testid="sandbox-turn-on" disabled={starting} onClick={onTurnOn}>{t("sandbox.turn_on")}</Button>
                </PublicPart>
              </LayoutSectionItemHeaderActions>
            ) : null}
          </LayoutSectionItemHeader>
          {failed ? <LayoutSectionItemFootnote className="text-destructive">{t("sandbox.turn_on_error")}</LayoutSectionItemFootnote> : null}
          {cloud ? <PublicPart path="settings.permissions.sandbox.support.cloud" value={{}}>
            <LayoutSectionItemFootnote>{t("sandbox.run_in_cloud")}</LayoutSectionItemFootnote>
          </PublicPart> : null}
        </LayoutSectionItem>
      </div>
    </PublicPart>
  );
}
