/** @jsxImportSource react */
import { t } from "@/i18n";
import { use, type ReactNode } from "react";
import { isOpenworkGatewayRuntime } from "@/app/lib/gateway-runtime";
import { WebStartupScreen } from "./workspace-startup-status";

export function StartupScreen({ message = t("startup.starting") }: { message?: string }) {
  if (isOpenworkGatewayRuntime()) return <WebStartupScreen message={message} />;
  return (
    <div className="flex min-h-dvh items-center justify-center bg-dls-surface p-6 text-dls-primary">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center text-sm">
        <p role="status" aria-live="polite">{message}</p>
        <p className="text-dls-secondary">{t("startup.slow")}</p>
        <button
          type="button"
          className="rounded-md border border-dls-border px-3 py-2 font-medium"
          onClick={() => window.location.reload()}
        >
          {t("common.reload")}
        </button>
      </div>
    </div>
  );
}

export function StartupApp({ startup }: { startup: Promise<ReactNode> }) {
  return use(startup);
}
