/** @jsxImportSource react */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { ConnectLinkClaims, ConnectLinkTransport, ConnectLinkVerifyErrorCode } from "@openwork/types/connect-link";

import { refreshDenBootstrapConfigFromShell } from "../../../app/lib/den";
import { connectLinkAccept, connectLinkVerify } from "../../../app/lib/desktop";
import {
  deepLinkBridgeEvent,
  drainPendingDeepLinks,
  type DeepLinkBridgeDetail,
} from "../../../app/lib/deep-link-bridge";
import { parseConnectDeepLink } from "../../../app/lib/openwork-links";
import { isDesktopRuntime } from "../../../app/utils";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { t } from "../../../i18n";
import { ConnectConfirmDialog, type ConnectConfirmPhase } from "./connect-confirm-dialog";

type ConnectLinkError = { code: ConnectLinkVerifyErrorCode; message: string };

type PendingConnectLink = {
  rawUrl: string;
  key: string;
  claims: ConnectLinkClaims;
  transport: ConnectLinkTransport;
};

type ConnectLinkProviderProps = {
  children: ReactNode;
};

export function ConnectLinkProvider({ children }: ConnectLinkProviderProps) {
  const [phase, setPhase] = useState<ConnectConfirmPhase | "idle" | "activation_declined">("idle");
  const [pending, setPending] = useState<PendingConnectLink | null>(null);
  const [error, setError] = useState<ConnectLinkError | null>(null);
  const handledLinksRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<PendingConnectLink | null>(null);

  const beginVerify = useCallback((rawUrl: string, key: string) => {
    handledLinksRef.current.add(key);
    setError(null);
    setPending(null);
    pendingRef.current = null;
    setPhase("verifying");

    void connectLinkVerify(rawUrl).then((result) => {
      if (result.ok) {
        const next = { rawUrl, key, claims: result.claims, transport: result.transport };
        pendingRef.current = next;
        setPending(next);
        setPhase("confirm");
        return;
      }
      setError({ code: result.code, message: result.message });
      setPhase("error");
    }).catch(() => {
      setError({ code: "invalid_token", message: t("cloud.could_not_verify_the_connect_link") });
      setPhase("error");
    });
  }, []);

  const handleUrls = useCallback((urls: readonly string[]) => {
    for (const rawUrl of urls) {
      const parsed = parseConnectDeepLink(rawUrl);
      if (!parsed || handledLinksRef.current.has(parsed.key)) continue;
      beginVerify(parsed.rawUrl, parsed.key);
      break;
    }
  }, [beginVerify]);

  useEffect(() => {
    if (typeof window === "undefined" || !isDesktopRuntime()) return;

    handleUrls(drainPendingDeepLinks(window));
    const handleDeepLink = (event: Event) => {
      handleUrls(((event as CustomEvent<DeepLinkBridgeDetail>).detail?.urls ?? []) as string[]);
    };

    window.addEventListener(deepLinkBridgeEvent, handleDeepLink);
    return () => window.removeEventListener(deepLinkBridgeEvent, handleDeepLink);
  }, [handleUrls]);

  const dismiss = useCallback(() => {
    setPhase("idle");
    setPending(null);
    pendingRef.current = null;
    setError(null);
  }, []);

  const confirm = useCallback(() => {
    const current = pendingRef.current;
    if (!current) return;
    setPhase("applying");

    void connectLinkAccept(current.rawUrl).then(async (result) => {
      if (!result.ok) {
        if (result.code === "activation_declined") {
          setPhase("activation_declined");
          return;
        }
        setError({ code: result.code, message: result.message });
        setPhase("error");
        return;
      }
      await refreshDenBootstrapConfigFromShell();
      dismiss();
    }).catch(() => {
      setError({ code: "invalid_token", message: t("cloud.could_not_apply_the_connect_link") });
      setPhase("error");
    });
  }, [dismiss]);

  return (
    <>
      {children}
      {phase === "activation_declined" ? (
        <Dialog open onOpenChange={(open) => { if (!open) dismiss(); }}>
          <DialogContent className="sm:max-w-md" data-testid="connect-confirm-dialog">
            <DialogHeader>
              <DialogTitle>{t("connect.linking_cancelled_title")}</DialogTitle>
              <DialogDescription data-testid="connect-error-message">
                {t("connect.linking_cancelled")}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={dismiss} data-testid="connect-error-dismiss">
                {t("common.close")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : (
        <ConnectConfirmDialog
          open={phase !== "idle"}
          phase={phase === "idle" ? "verifying" : phase}
          claims={pending?.claims ?? null}
          transport={pending?.transport ?? null}
          currentHost={null}
          error={error}
          onConfirm={confirm}
          onDismiss={dismiss}
        />
      )}
    </>
  );
}
