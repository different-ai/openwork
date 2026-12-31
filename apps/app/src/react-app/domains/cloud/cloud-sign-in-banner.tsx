/** @jsxImportSource react */
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
export { CloudSignInEmptyState } from "@/react-app/design-system/cloud-sign-in-empty-state";
import { t } from "../../../i18n";

export function CloudSignInBanner(props: {
  media: ReactNode;
  message: string;
  onSignIn?: () => void;
  testId?: string;
}) {
  return (
    <div data-testid={props.testId} className="flex items-center gap-4 rounded-xl border border-dls-border bg-dls-surface px-4 py-3">
      <div className="flex shrink-0 -space-x-1.5" aria-hidden>{props.media}</div>
      <p className="min-w-0 flex-1 text-[13px] text-dls-text">{props.message}</p>
      {props.onSignIn ? (
        <Button size="sm" className="shrink-0" onClick={props.onSignIn}>
          {t("extensions.sign_up_action")}
        </Button>
      ) : null}
    </div>
  );
}
