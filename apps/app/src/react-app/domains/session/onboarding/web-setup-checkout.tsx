import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import type { ChatOffer, ChatReceipt } from "@openwork/types/den/billing-plans";
import { availableWebWorkspace, isWebChatComputer, type CloudChatComputers } from "@openwork/types/den/remote-sessions";
import { DenApiError } from "@/app/lib/den";
import { checkoutIntent, pendingCheckout, saveCheckout, writeWebHandoff, type WebCheckout } from "@/react-app/kernel/web-chat-handoff";
import { Button } from "@/components/ui/button";
import { refreshProviderListQueries } from "@/react-app/infra/provider-list-query";
import { cloudEngineScope } from "@/react-app/kernel/cloud-engine";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";
import { webDraftsReady } from "../sync/web-draft-parts";
import { currentWebAccount, monthlyPrice, type WebAccount, type WebSetupDetails } from "@/react-app/kernel/web-setup-context";

type Product = ChatOffer["product"];
type Result = { product: Product; state: ChatReceipt["state"] | "error" | "starting" | "mismatch"; canceled?: boolean };
const productName = (product: Product) => product === "web" ? "Cloud computer" : "OpenWork Models";

let restoreGeneration = 0;
function subscribeToRestore(notify: () => void) {
  const restore = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    restoreGeneration++;
    notify();
  };
  window.addEventListener("pageshow", restore);
  return () => window.removeEventListener("pageshow", restore);
}

export function sameQuote(a: ChatOffer, b: ChatOffer) {
  return a.product === b.product && a.unitAmount === b.unitAmount && a.quantity === b.quantity
    && a.otherMonthlyTotal === b.otherMonthlyTotal && a.currency === b.currency && a.interval === b.interval;
}

export function useWebCheckout(account: WebAccount, chat: string | null, refresh: () => void, open: () => void) {
  const { scope, client, org } = account;
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [pending, setPending] = useState(() => pendingCheckout(scope));
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const current = useRef(chat);
  current.current = chat;
  const remember = useCallback((value: WebCheckout | null) => {
    const saved = saveCheckout(scope, value);
    setPending(value);
    return saved;
  }, [scope]);

  const verify = useCallback(async (intent: "check" | "withdraw", item: WebCheckout) => {
    if (lock.current || !item.sessionId || !currentWebAccount(account)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const active = () => currentWebAccount(account) && pendingCheckout(scope)?.reference === item.reference;
    try {
      const receipt = { product: item.product, reference: item.reference, sessionId: item.sessionId };
      const response = await client.checkChatCheckout(org, receipt, intent);
      if (!active()) return;
      if (response.state === "confirmed") {
        const confirmed = await client.checkChatCheckout(org, receipt, "claim");
        if (!active()) return;
        if (!confirmed.synced || confirmed.state !== "confirmed") throw new Error("checkout_unconfirmed");
        void cache.invalidateQueries({ queryKey: ["den", "cloud-chat-composer"] });
        void cache.invalidateQueries({ queryKey: ["den", "cloud-chat-computers", org] });
        if (item.product === "inference") void refreshProviderListQueries(cache);
      }
      setResult({ product: item.product, state: response.state, canceled: intent === "withdraw" });
      if (response.state !== "open" && response.state !== "pending") {
        remember(null);
        refresh();
      }
    } catch {
      if (active()) setResult({ product: item.product, state: "error", canceled: intent === "withdraw" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [account, cache, client, org, refresh, remember, scope]);

  const generation = useSyncExternalStore(subscribeToRestore, () => restoreGeneration, () => 0);
  const handled = useRef(generation);
  const incoming = checkoutIntent(pending);
  useQuery({
    queryKey: ["den", "web-checkout-return", scope, pathname, chat, pending?.reference, incoming, generation],
    enabled: pathname.startsWith("/workspace/") && (!!incoming || handled.current !== generation),
    gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
      if (!currentWebAccount(account)) return null;
      const item = pendingCheckout(scope);
      const intent = checkoutIntent(item);
      const restored = handled.current !== generation;
      handled.current = generation;
      if (!intent && !restored) return null;
      setPending(item);
      if (intent && item && intent !== "mismatch" && item.chat !== chat) {
        navigate(workspaceSessionRoute(cloudEngineScope(org), item.chat), { replace: true });
        return null;
      }
      if (intent) {
        writeWebHandoff("return", null);
        open();
      }
      if (intent === "mismatch") setResult({ product: item?.product ?? "web", state: "mismatch" });
      else if (item?.sessionId) await verify(intent ?? "check", item);
      return null;
    },
  });

  const start = async (offer: ChatOffer) => {
    if (lock.current || !currentWebAccount(account)) return;
    const active = pendingCheckout(scope);
    if (active && (active.sessionId || !sameQuote(active, offer))) return;
    lock.current = true;
    const ready = await webDraftsReady();
    if (!ready || !currentWebAccount(account) || current.current !== chat) {
      lock.current = false;
      if (!ready) setError("Your draft is still here. Finish or remove large attachments before leaving this tab for checkout.");
      return;
    }
    const quote = { ...offer, reference: active?.reference ?? crypto.randomUUID() };
    const origin = active ? active.chat : chat;
    const attempt = { ...quote, chat: origin, sessionId: null };
    if (!remember(attempt)) {
      lock.current = false;
      setPending(null);
      setError("Your browser couldn’t save a way back to this chat. Allow site storage and try again.");
      return;
    }
    setBusy(true);
    setError("");
    setResult({ product: quote.product, state: "starting" });
    try {
      const response = await client.startChatCheckout(org, quote);
      if (!currentWebAccount(account) || pendingCheckout(scope)?.reference !== quote.reference) return;
      if (!remember({ ...attempt, sessionId: response.sessionId })) throw new Error("checkout_storage");
      if (current.current === chat) window.location.assign(response.url);
    } catch (reason) {
      if (!currentWebAccount(account)) return;
      if (reason instanceof DenApiError && [400, 402, 403, 404, 409, 422].includes(reason.status)) {
        remember(null);
        refresh();
        setError("Billing or access changed. Check the latest details before trying again.");
      } else setError("Couldn’t open checkout. You can retry from here.");
    } finally {
      lock.current = false;
      setBusy(false);
      setResult(null);
    }
  };
  const dismiss = () => { setError(""); setResult(null); };
  const dismissAttempt = () => {
    if (lock.current || !currentWebAccount(account)) return;
    const stored = pendingCheckout(scope);
    if (pending && !pending.sessionId && stored?.reference === pending.reference && !stored.sessionId) {
      remember(null);
      refresh();
    }
    dismiss();
  };
  return { pending, result, busy, error, start, verify, dismiss, dismissAttempt };
}

type Checkout = ReturnType<typeof useWebCheckout>;

export function WebReceipt({ checkout, close, details }: { checkout: Checkout; close: () => void; details?: WebSetupDetails }) {
  const { pending, result, busy, error, start, verify, dismissAttempt } = checkout;
  if (!result && !pending && !error) return null;
  const product = pending?.product ?? result?.product;
  const name = product && productName(product);
  const state = result?.state;
  const offer = details?.offers.find(row => row.product === product);
  const retry = pending && !pending.sessionId && offer && sameQuote(offer, pending) ? offer : null;
  const message = busy ? state === "starting" ? "Opening checkout…" : "Checking payment…"
    : state === "mismatch" ? "This return link doesn’t match a checkout in this tab and workspace. Check Billing in the original workspace."
    : pending && details && !details.canManageBilling ? "You no longer have billing access. Ask an admin to check this checkout."
    : pending && !pending.sessionId && details && !retry ? "Checkout didn’t open and the offer changed. Dismiss this attempt to review your current options."
    : error || (pending && !pending.sessionId ? "Checkout didn’t open. You can retry or dismiss this attempt."
    : state === "confirmed" ? product === "web" ? "Cloud computer is included now. Start it when you need it." : "OpenWork Models is ready. Choose a model in chat when you need it."
    : state === "expired" ? result?.canceled ? "Checkout canceled. You can keep chatting." : "Checkout expired. You can review the current price below."
    : state === "failed" ? "Payment didn’t go through. You can try again."
    : state === "superseded" ? "There’s a more recent checkout. Check Billing for its status."
    : state === "error" ? "We couldn’t confirm the payment status. Check again before starting another checkout."
    : state === "pending" ? `Waiting for ${name} to be confirmed. You can keep chatting.`
    : `${name} checkout is unfinished. Check its status or cancel it here.`);
  return <PublicPart path="session.webSetup.recovery" value={{}}>
    <div className="my-4 space-y-2 rounded-2xl bg-muted/60 p-4 text-sm">
      <p role="status">{message}</p>
      {!busy && <div className="flex flex-wrap gap-1">
        {pending?.sessionId && details?.canManageBilling !== false && <>
          <PublicPart path="session.webSetup.checkPayment" value={{}}>
            <Button type="button" className="h-11" variant="outline" onClick={() => void verify("check", pending)}>Check again</Button>
          </PublicPart>
          {state !== "pending" && <PublicPart path="session.webSetup.cancelPayment" value={{}}>
            <Button type="button" className="h-11" variant="ghost" onClick={() => void verify("withdraw", pending)}>Cancel checkout</Button>
          </PublicPart>}
        </>}
        {retry && <PublicPart path="session.webSetup.retryPayment" value={{}}>
          <Button type="button" className="h-11" variant="outline" onClick={() => void start(retry)}>Retry checkout</Button>
        </PublicPart>}
        {!pending?.sessionId && <PublicPart path="session.webSetup.dismissPayment" value={{}}>
          <Button type="button" className="h-11" variant="ghost" onClick={dismissAttempt}>Dismiss</Button>
        </PublicPart>}
        <PublicPart path="session.webSetup.paymentReturn" value={{}}>
          <Button type="button" className="h-11" variant="ghost" onClick={close}>Back to chat</Button>
        </PublicPart>
      </div>}
    </div>
  </PublicPart>;
}

export function WebPurchase({ offer, checkout, own, close }: {
  offer: ChatOffer; checkout: Checkout; own: () => void; close: () => void;
}) {
  const computer = offer.product === "web";
  const added = offer.unitAmount * offer.quantity;
  return <PublicPart path="session.webSetup.purchase" value={{}}>
    <section className="space-y-4 pt-4 text-sm">
      <p>{computer ? "Run file and spreadsheet tasks while your own computer is offline." : "Use more models across your workspace. You can keep your current model."}</p>
      {computer && <PublicPart path="session.webSetup.ownComputer" value={{}}>
        <Button type="button" className="h-11 w-full" variant="outline" onClick={own}>Use my own computer</Button>
      </PublicPart>}
      <div className="space-y-2 border-y py-4">
        <p className="flex items-start justify-between gap-3"><span>{productName(offer.product)}</span><span className="shrink-0 tabular-nums">{monthlyPrice(added)}/month</span></p>
        <p className="text-[13px] text-muted-foreground">{monthlyPrice(offer.unitAmount)} per person × {offer.quantity} {offer.quantity === 1 ? "person" : "people"}, including eligible invitations.</p>
        {offer.otherMonthlyTotal > 0 && <>
          <p className="flex justify-between gap-2 text-muted-foreground"><span>{computer ? "OpenWork Models" : "Cloud computer"} (existing)</span><span className="shrink-0">{monthlyPrice(offer.otherMonthlyTotal)}/month</span></p>
          <p className="flex justify-between gap-2 font-medium"><span>Both subscriptions</span><span className="shrink-0">{monthlyPrice(added + offer.otherMonthlyTotal)}/month</span></p>
        </>}
      </div>
      <p className="text-[13px] leading-5 text-muted-foreground">Checkout adds {productName(offer.product)} only. The subscription renews monthly. Review taxes and the amount due in Stripe before paying.</p>
      <PublicPart path="session.webSetup.reviewPayment" value={{}}>
        <Button type="button" className="h-11 w-full" variant="outline" disabled={checkout.busy || !!checkout.pending} onClick={() => void checkout.start(offer)}>Review in Stripe</Button>
      </PublicPart>
      <PublicPart path="session.webSetup.keepChatting" value={{}}>
        <Button type="button" className="h-11 w-full" variant="ghost" disabled={checkout.busy} onClick={close}>Keep chatting</Button>
      </PublicPart>
    </section>
  </PublicPart>;
}

export function StartWebComputer({ account, close, task }: {
  account: WebAccount;
  close: () => void;
  task?: {
    target: string | null;
    current: () => boolean;
    resume: (computer: CloudChatComputers["computers"][number]) => Promise<void>;
  };
}) {
  const { client, org } = account;
  const cache = useQueryClient();
  const [status, setStatus] = useState<"idle" | "starting" | "ready" | "slow" | "failed" | "changed">("idle");
  const active = useRef(false);
  const [intended, setIntended] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const start = async () => {
    if (active.current || !currentWebAccount(account)) return;
    active.current = true;
    setStatus("starting");
    const valid = () => panel.current?.isConnected && active.current && currentWebAccount(account) && (!task || task.current());
    try {
      const details = await client.getChatSetup(org);
      if (!valid() || !details.canStartComputer || !details.hasComputer) throw new Error("computer_unavailable");
      const before = (await client.listCloudChatComputers(org)).computers.filter(row => isWebChatComputer(row.id));
      if (!valid()) return;
      if (before.length > 1 || (intended && intended !== before[0]?.id) || (task && task.target !== (before[0]?.id ?? null))) {
        setStatus("changed");
        return;
      }
      const target = before[0]?.id ?? null;
      setIntended(target);
      for (let i = 0; i < 20 && valid(); i++) {
        const instance = status === "failed" && i === 0 ? await client.retryCloudInstance(org) : await client.getCloudInstance(org);
        if (!valid()) return;
        if (instance.status === "failed") throw new Error("start_failed");
        if (instance.status === "ready") {
          const choices = (await client.listCloudChatComputers(org)).computers.filter(availableWebWorkspace);
          if (!valid()) return;
          if (choices.length > 1 || (target && choices.length && choices[0].id !== target)) { setStatus("changed"); return; }
          if (choices.length && !choices[0].startsWhenNeeded) {
            await cache.invalidateQueries({ queryKey: ["den", "cloud-chat-computers", org] });
            if (!valid()) return;
            setStatus("ready");
            if (task) await task.resume(choices[0]);
            return;
          }
        }
        await new Promise(resolve => window.setTimeout(resolve, 3_000));
      }
      if (valid()) setStatus("slow");
    } catch {
      if (valid()) setStatus("failed");
    } finally {
      active.current = false;
      if (panel.current) setStatus(value => value === "starting" ? "changed" : value);
    }
  };
  const line = {
    idle: task ? "Start your Cloud computer and continue this request here." : "Start your workspace computer, then select it in the chat where you need it.",
    starting: "Starting your Cloud computer…",
    slow: "Startup is taking longer than usual. You can keep chatting while it finishes.",
    ready: task ? "Your Cloud computer is ready." : "Your Cloud computer is ready. Choose it in the chat’s computer menu.",
    failed: "We couldn’t confirm startup. Your purchase is saved.",
    changed: "Your computer changed. Check the available computers in chat.",
  }[status];
  return <PublicPart path="session.webSetup.startComputer" value={{}}>
    <div ref={panel} className={task ? "w-full space-y-2 text-[13px]" : "mt-5 space-y-3"}>
      <p role="status">{line}</p>
      {status !== "ready" && status !== "changed" && <PublicPart path="session.webSetup.start" value={{}}>
      <Button type="button" className="h-11 w-full" disabled={status === "starting"} onClick={() => void start()}>
        {status === "failed" ? "Try again" : status === "slow" ? "Check again" : task ? "Start and continue" : "Start Cloud computer"}
      </Button>
      </PublicPart>}
      <PublicPart path="session.webSetup.computerReturn" value={{}}>
        <Button type="button" className="h-11 w-full" variant="ghost" onClick={close}>{task ? "Other options" : "Back to chat"}</Button>
      </PublicPart>
    </div>
  </PublicPart>;
}
