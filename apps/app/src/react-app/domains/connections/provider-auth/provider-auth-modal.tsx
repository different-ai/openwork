/** @jsxImportSource react */
import {
  CLAUDE_AGENT_HOST_PROVIDER_ID,
  CLAUDE_AGENT_PROVIDER_ID,
  CLAUDE_CODE_INSTALL_POLL_MS,
  CLAUDE_CODE_NAME,
  CLAUDE_CODE_SETUP_URL,
  CLAUDE_CODE_SIGN_IN_COMMAND,
  claudeAgentConnected,
  claudeAgentProblem,
  claudeCodeMissing,
  type ClaudeAgentSetupState,
} from "@/app/lib/claude-agent";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  Loader2,
  Search,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { currentLocale, t } from "@/i18n";
import { useIsMobile } from "@/hooks/use-mobile";
import { openDesktopUrl } from "@/app/lib/desktop";
import { accountMethod, type ProviderAccount } from "@/react-app/infra/provider-accounts";
import { isDesktopRuntime } from "@/app/utils";
import { compareProviders } from "@/app/utils/providers";
import { Button } from "@/components/ui/button";
import { NativeOAuthPanel } from "./native-oauth-panel";
import { ProviderMethodFields } from "./provider-method-fields";
import { providerFormState, type ProviderAnswers } from "./provider-methods";
import { ProviderIcon } from "../../../design-system/provider-icon";
import { OrganizationMark, ProviderSectionLabel, ProviderStatus, ProviderTile } from "../../settings/pages/provider-rows";
import { autoProviderSubtitle } from "../../models/model-catalog";
import { showsRetiredOpencodeZen } from "@/app/cloud/desktop-app-restrictions";
import type { SecretFieldHandle } from "@/components/secret-field";
import { SecretTextInput } from "../../../design-system/secret-text-input";
import { reportActivationEvent } from "../../cloud/activation/use-activation";
import { TextInput } from "../../../design-system/text-input";
import type {
  ProviderAuthMethod,
  ProviderAuthProvider,
  ProviderOAuthStartResult,
} from "./store";

type ProviderAuthEntry = {
  id: string;
  name: string;
  methods: ProviderAuthMethod[];
  connected: boolean;
  env: string[];
};

type ProviderOAuthSession = ProviderOAuthStartResult & {
  providerId: string;
  methodLabel: string;
};

export const PROVIDER_LABELS: Record<string, string> = {
  openwork: "OpenWork",
  opencode: "OpenCode Zen",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  openrouter: "OpenRouter",
};

const OPENWORK_MODELS_PROVIDER_ID = "openwork";

export type ProviderAuthModalProps = {
  onConnected?: (providerId: string) => void;
  renderPicker?: (props: {
    personal: ProviderAuthEntry[];
    error: string | null;
    onPersonal: (id: string) => void;
    onConnected?: (providerId: string) => void;
    onClose: () => void;
  }) => React.ReactElement;
  claudeAgent?: ClaudeAgentSetupState;
  onConnectClaudeAgent?: () => Promise<unknown>;
  onSignInClaudeAgent?: () => Promise<unknown>;
  onCancelClaudeAgentSignIn?: () => unknown;
  onCheckClaudeAgentInstalled?: () => unknown;
  open: boolean;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  accounts?: ReadonlyMap<string, { accounts: ProviderAccount[]; environment?: string }>;
  replacing?: string;
  preferredProviderId?: string | null;
  providers: ProviderAuthProvider[];
  connectedProviderIds: string[];
  keylessProviderIds?: ReadonlySet<string>;
  gatewayProviderIds?: ReadonlySet<string>;
  authMethods: Record<string, ProviderAuthMethod[]>;
  onSelect: (providerId: string, methodIndex?: number, answer?: ProviderAnswers) => Promise<ProviderOAuthStartResult>;
  onSubmitApiKey: (providerId: string, apiKey: string, answer?: ProviderAnswers) => Promise<string | void>;
  onSubmitOAuth: (
    providerId: string,
    methodIndex: number,
    code?: string,
    attemptID?: string,
  ) => Promise<{ connected: boolean; pending?: boolean; message?: string }>;
  onRefreshProviders?: () => Promise<unknown>;
  openWorkModelsState?: "included" | "off" | "unavailable";
  hideOpenWorkModelsDeviceRow?: boolean;
  organizationName?: string;
  organizationProviderIds?: ReadonlySet<string>;
  organizationProviderCount?: number;
  onOpenDen?: () => void;
  onClose: () => void;
};

export default function ProviderAuthModal(props: ProviderAuthModalProps) {
  const [view, setView] = useState<
    "list" | "method" | "fields" | "api" | "oauth-code" | "oauth-auto" | "external"
  >("list");
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<ProviderAuthMethod | null>(null);
  const [formInputs, setFormInputs] = useState<ProviderAnswers>({});
  const form = providerFormState(selectedMethod?.form, formInputs);
  const formFields = <ProviderMethodFields fields={form.visible} answer={form.answer}
    onChange={(key, value) => setFormInputs(inputs => ({ ...inputs, [key]: value }))} />;
  const activeAttempt = useRef<ProviderOAuthSession | null>(null);
  const startGeneration = useRef(0);
  const abandonAttempt = () => {
    startGeneration.current += 1;
    activeAttempt.current?.cancel?.();
    activeAttempt.current = null;
  };
  const apiKeyField = useRef<SecretFieldHandle>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [oauthCodeInput, setOauthCodeInput] = useState("");
  const [oauthSession, setOauthSession] = useState<ProviderOAuthSession | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeEntryIndex, setActiveEntryIndex] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pollingBusy, setPollingBusy] = useState(false);
  const [oauthAutoBusy, setOauthAutoBusy] = useState(false);
  const [oauthCodeCopied, setOauthCodeCopied] = useState(false);
  const [oauthBrowserOpened, setOauthBrowserOpened] = useState(false);
  const [claudeCommandCopied, setClaudeCommandCopied] = useState(false);
  const [claudeFound, setClaudeFound] = useState(false);
  const claudeWasMissing = useRef(false);
  const checkClaudeInstalled = useRef(props.onCheckClaudeAgentInstalled);
  checkClaudeInstalled.current = props.onCheckClaudeAgentInstalled;

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobile();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const providerButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const returnProviderIdRef = useRef<string | null>(null);
  const previousViewRef = useRef(view);
  const providerPollRef = useRef<number | null>(null);
  const providerPollsInFlight = useRef(0);
  const oauthAutoPollRef = useRef<number | null>(null);
  const oauthCodeCopiedResetRef = useRef<number | null>(null);
  const autoOpenedPreferredProviderIdRef = useRef<string | null>(null);

  const formatProviderName = (id: string, fallback?: string) => {
    const named = fallback?.trim();
    if (named) return named;

    const normalized = id.trim();
    const mapped = PROVIDER_LABELS[normalized.toLowerCase()];
    if (mapped) return mapped;

    const cleaned = normalized.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    if (!cleaned) return id;

    return cleaned
      .split(" ")
      .flatMap((word) => {
        if (!word) return [];
        if (/\d/.test(word) || word.length <= 3) {
          return [word.toUpperCase()];
        }
        const lower = word.toLowerCase();
        return [lower.charAt(0).toUpperCase() + lower.slice(1)];
      })
      .join(" ");
  };

  const isOpenAiHeadlessMethod = (method: ProviderAuthMethod) => {
    const label = method.label.toLowerCase();
    return method.type === "oauth" && (label.includes("headless") || label.includes("device"));
  };

  const isOpenAiProvider = (id: string, fallbackName?: string) => {
    const normalizedId = id.trim().toLowerCase();
    const normalizedName = fallbackName?.trim().toLowerCase() ?? "";
    return normalizedId === "openai" || normalizedName === "openai";
  };

  const isAnthropicProvider = (id: string, fallbackName?: string) => {
    const normalizedId = id.trim().toLowerCase();
    const normalizedName = fallbackName?.trim().toLowerCase() ?? "";
    return normalizedId === "anthropic" || normalizedName === "anthropic";
  };

  const isOpencodeZenProvider = (id: string) => id.trim().toLowerCase() === "opencode";

  const OPENCODE_ZEN_KEY_URL = "https://opencode.ai/auth";

  const openExternalUrl = async (url: string) => {
    if (!url) return;
    if (isDesktopRuntime()) {
      await openDesktopUrl(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const isClaudeProMaxMethod = (method: ProviderAuthMethod) => {
    const label = method.label.toLowerCase();
    return method.type === "oauth" && (label.includes("pro/max") || label.includes("create an api key"));
  };

  const entries = useMemo<ProviderAuthEntry[]>(() => {
    const methods = props.authMethods ?? {};
    const connected = new Set(props.connectedProviderIds ?? []);
    const providers = props.providers ?? [];

    const providersById = new Map(providers.map((provider) => [provider.id, provider]));
    const nextEntries = Object.keys(methods)
      .filter((id) => !props.gatewayProviderIds?.has(id))
      .flatMap((id) => {
        if (props.replacing !== undefined && props.preferredProviderId !== id) return [];
        const provider = providersById.get(id);
        const entryMethods = (methods[id] ?? []).filter((method) => {
          if (props.replacing !== undefined) return method.type === "api";
          if (isAnthropicProvider(id, provider?.name) && isClaudeProMaxMethod(method)) {
            return false;
          }
          if (!isOpenAiProvider(id, provider?.name)) return true;
          if (method.type !== "oauth") return true;
          return Boolean(method.methodID) || !isOpenAiHeadlessMethod(method);
        });
        if (entryMethods.length === 0) return [];
        if (id === "openai") {
          entryMethods.sort((left, right) =>
            Number(right.methodID === "chatgpt-token-sharing") - Number(left.methodID === "chatgpt-token-sharing"));
        }
        return [{
          id,
          name: formatProviderName(id, provider?.name),
          methods: entryMethods,
          connected: connected.has(id) && !props.keylessProviderIds?.has(id),
          env: Array.isArray(provider?.env) ? provider.env : [],
        } satisfies ProviderAuthEntry];
      })
      .sort(compareProviders);

    return nextEntries.filter((entry) => entry.id !== OPENWORK_MODELS_PROVIDER_ID && entry.id !== "openwork-free");
  }, [props.replacing, props.preferredProviderId, props.authMethods, props.connectedProviderIds, props.gatewayProviderIds, props.keylessProviderIds, props.providers]);

  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.id === selectedProviderId) ?? null,
    [entries, selectedProviderId],
  );

  const resolvedView = selectedEntry ? view : "list";
  const claudeChecking = Boolean(props.claudeAgent?.checking);
  const claudeBusy = Boolean(props.claudeAgent?.busy);
  const claudeSigningIn = Boolean(props.claudeAgent?.signingIn);
  const claudeCanSignIn = Boolean(props.claudeAgent?.canSignIn && props.onSignInClaudeAgent);
  const claudeReason = claudeChecking || claudeSigningIn ? null : props.claudeAgent?.error ?? claudeAgentProblem(props.claudeAgent)?.message ?? null;
  const claudeInstalled = props.claudeAgent?.installed;
  const claudeMissing = claudeCanSignIn && !claudeChecking && !claudeSigningIn
    && (claudeInstalled === false || (claudeInstalled === undefined && claudeCodeMissing(claudeReason)));
  const claudeError = claudeCanSignIn && claudeCodeMissing(claudeReason) ? null : claudeReason;
  const errorMessage = localError ?? (resolvedView === "external" ? claudeError : props.error);

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const matched = query
      ? entries.filter((entry) => {
          const methodText = entry.methods.map((method) => method.label || (method.type === "oauth" ? "OAuth" : "API key")).join(" ");
          return `${entry.name} ${entry.id} ${methodText}`.toLowerCase().includes(query);
        })
      : entries;
    return [
      ...matched.filter((entry) => entry.connected),
      ...matched.filter((entry) => !entry.connected),
    ];
  }, [entries, searchQuery]);

  const connectedCount = useMemo(
    () => filteredEntries.filter((entry) => entry.connected).length,
    [filteredEntries],
  );

  const oauthInstructions = oauthSession?.authorization.instructions?.trim() ?? "";
  const isOpenAiHeadlessSession = Boolean(
    oauthSession && oauthSession.providerId === "openai" && oauthSession.methodLabel.toLowerCase().includes("headless"),
  );
  const shouldStartOauthAutoPolling =
    props.open &&
    resolvedView === "oauth-auto" &&
    oauthSession && !oauthSession.attemptID &&
    (!isOpenAiHeadlessSession || oauthBrowserOpened);

  const oauthDisplayCode = useMemo(() => {
    if (!oauthInstructions) return "";
    const matched = oauthInstructions.match(/[A-Z0-9]{4}-[A-Z0-9]{4,5}/)?.[0];
    if (matched) return matched;
    if (oauthInstructions.includes(":")) {
      return oauthInstructions.split(":").slice(1).join(":").trim();
    }
    return oauthInstructions;
  }, [oauthInstructions]);

  const methodLabel = (method: ProviderAuthMethod) =>
    method.label || (method.type === "oauth" ? "OAuth" : "API key");
  const displayMethodLabel = (method: ProviderAuthMethod) => {
    const label = methodLabel(method);
    if (currentLocale() === "en") return label;
    if (method.type === "api" && (/^api key$/i.test(label) || label === t("providers.api_key_label"))) return t("settings.ai.api_key");
    if (method.methodID === "chatgpt-token-sharing") return t("provider_setup.chatgpt_signin");
    if (method.methodID === "chatgpt-browser") return t("provider_setup.chatgpt_browser");
    if (method.methodID === "chatgpt-headless") return t("provider_setup.chatgpt_device");
    if (method.type === "external") return t("settings.ai.claude_code_login");
    return label;
  };

  const actionDisabled = props.loading || props.submitting;

  const resetState = () => {
    if (oauthCodeCopiedResetRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(oauthCodeCopiedResetRef.current);
      oauthCodeCopiedResetRef.current = null;
    }
    abandonAttempt();
    setSelectedMethod(null);
    setFormInputs({});
    setView("list");
    setSelectedProviderId(null);
    apiKeyField.current?.clear();
    setHasApiKey(false);
    setOauthCodeInput("");
    setOauthSession(null);
    setSearchQuery("");
    setActiveEntryIndex(0);
    setLocalError(null);
    setOauthCodeCopied(false);
    setOauthBrowserOpened(false);
    setClaudeCommandCopied(false);
    setClaudeFound(false);
    claudeWasMissing.current = false;
  };

  const stopProviderPolling = () => {
    if (providerPollRef.current !== null) {
      window.clearInterval(providerPollRef.current);
      providerPollRef.current = null;
    }
  };

  const stopOauthAutoPolling = () => {
    if (oauthAutoPollRef.current !== null) {
      window.clearInterval(oauthAutoPollRef.current);
      oauthAutoPollRef.current = null;
    }
  };

  const handleClose = () => {
    if (props.claudeAgent?.busy && claudeCanSignIn) void props.onCancelClaudeAgentSignIn?.();
    void props.onRefreshProviders?.();
    stopOauthAutoPolling();
    stopProviderPolling();
    resetState();
    props.onClose();
  };

  useEffect(() => {
    if (!props.open) {
      autoOpenedPreferredProviderIdRef.current = null;
      resetState();
    }
  }, [props.open]);

  useEffect(() => {
    if (!props.open || resolvedView !== "list") return;
    const total = filteredEntries.length;
    if (total <= 0) {
      setActiveEntryIndex(0);
      return;
    }
    setActiveEntryIndex((current) => Math.max(0, Math.min(current, total - 1)));
  }, [filteredEntries.length, props.open, resolvedView]);

  useLayoutEffect(() => {
    const previous = previousViewRef.current;
    previousViewRef.current = resolvedView;
    if (!props.open || previous === resolvedView) return;
    const providerButton = returnProviderIdRef.current
      ? providerButtonsRef.current.get(returnProviderIdRef.current) : null;
    const target = resolvedView === "list" ? providerButton ?? titleRef.current : titleRef.current;
    target?.focus({ preventScroll: true });
  }, [props.open, resolvedView]);

  useEffect(() => {
    if (!props.open || props.loading || resolvedView !== "list") return;

    const preferredId = props.preferredProviderId?.trim().toLowerCase() ?? "";
    if (!preferredId || autoOpenedPreferredProviderIdRef.current === preferredId) return;

    const claudeCode = preferredId === CLAUDE_AGENT_PROVIDER_ID;
    const entry = entries.find((item) => item.id.trim().toLowerCase() === (claudeCode ? CLAUDE_AGENT_HOST_PROVIDER_ID : preferredId));
    const externalMethod = claudeCode ? entry?.methods.find((method) => method.type === "external") : undefined;
    if (!entry || (claudeCode && !externalMethod)) return;

    autoOpenedPreferredProviderIdRef.current = preferredId;
    queueMicrotask(() => {
      if (!externalMethod) { handleEntrySelect(entry); return; }
      setSelectedProviderId(entry.id);
      returnProviderIdRef.current = entry.id;
      void handleMethodSelect(externalMethod, entry);
    });
  }, [
    entries,
    props.loading,
    props.open,
    props.preferredProviderId,
    resolvedView,
  ]);

  const claudeStepOpen = props.open && resolvedView === "external" && claudeCanSignIn;
  useEffect(() => {
    if (!claudeStepOpen) return;
    const check = () => {
      if (document.visibilityState === "visible") void checkClaudeInstalled.current?.();
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const timer = claudeMissing ? window.setInterval(check, CLAUDE_CODE_INSTALL_POLL_MS) : null;
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [claudeMissing, claudeStepOpen]);

  useEffect(() => {
    if (claudeMissing) { claudeWasMissing.current = true; setClaudeFound(false); return; }
    if (!claudeWasMissing.current || claudeInstalled !== true) return;
    claudeWasMissing.current = false;
    setClaudeFound(true);
  }, [claudeInstalled, claudeMissing]);

  useEffect(() => {
    return () => {
      abandonAttempt();
      stopOauthAutoPolling();
      stopProviderPolling();
      if (oauthCodeCopiedResetRef.current !== null) {
        window.clearTimeout(oauthCodeCopiedResetRef.current);
        oauthCodeCopiedResetRef.current = null;
      }
    };
  }, []);

  const isOauthView = resolvedView === "oauth-code" || resolvedView === "oauth-auto";
  const activeProviderId = oauthSession?.providerId ?? selectedProviderId;
  const isActiveProviderConnected =
    !!activeProviderId && (props.connectedProviderIds ?? []).includes(activeProviderId);

  const pollProviders = async () => {
    const id = activeProviderId;
    if (!id || providerPollsInFlight.current > 0) return;
    providerPollsInFlight.current += 1;
    setPollingBusy(true);
    try {
      await props.onRefreshProviders?.();
    } finally {
      providerPollsInFlight.current -= 1;
      setPollingBusy(providerPollsInFlight.current > 0);
    }
    if ((props.connectedProviderIds ?? []).includes(id)) {
      handleClose();
      props.onConnected?.(id);
    }
  };

  const startProviderPolling = () => {
    if (typeof window === "undefined") return;
    if (providerPollRef.current !== null) return;
    void pollProviders();
    providerPollRef.current = window.setInterval(() => {
      void pollProviders();
    }, 2000);
  };

  useEffect(() => {
    if (!props.open || !isOauthView || oauthSession?.attemptID) {
      stopProviderPolling();
      return;
    }
    if (isActiveProviderConnected) {
      handleClose();
      props.onConnected?.(activeProviderId);
      return;
    }
    startProviderPolling();
  }, [isActiveProviderConnected, isOauthView, props.open, oauthSession?.attemptID]);

  const openOauthUrl = async (url: string) => {
    if (!url) return;
    await openDesktopUrl(url);
    setOauthBrowserOpened(true);
  };

  const copyOauthDisplayCode = async () => {
    const code = oauthDisplayCode.trim();
    if (!code) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setLocalError(t("provider_setup.clipboard_unavailable"));
      return;
    }
    await navigator.clipboard.writeText(code);
    setOauthCodeCopied(true);
    if (typeof window === "undefined") return;
    if (oauthCodeCopiedResetRef.current !== null) {
      window.clearTimeout(oauthCodeCopiedResetRef.current);
    }
    oauthCodeCopiedResetRef.current = window.setTimeout(() => {
      setOauthCodeCopied(false);
      oauthCodeCopiedResetRef.current = null;
    }, 2000);
  };

  const submitOauth = async (providerId: string, methodIndex: number, code?: string) => {
    const trimmedCode = code?.trim();
    setLocalError(null);
    try {
      return await props.onSubmitOAuth(providerId, methodIndex, trimmedCode || undefined);
    } catch (error) {
      const message = error instanceof Error ? error.message : t("provider_setup.oauth_finish_failed");
      setLocalError(message);
      throw error instanceof Error ? error : new Error(message);
    }
  };

  const attemptOauthAutoCompletion = async () => {
    const session = oauthSession;
    if (!session || oauthAutoBusy) return;
    setOauthAutoBusy(true);
    try {
      const result = await submitOauth(session.providerId, session.methodIndex);
      if (result?.connected) {
        stopOauthAutoPolling();
      }
    } finally {
      setOauthAutoBusy(false);
    }
  };

  const startOauthAutoPolling = () => {
    if (typeof window === "undefined") return;
    if (oauthAutoPollRef.current !== null) return;
    void attemptOauthAutoCompletion();
    oauthAutoPollRef.current = window.setInterval(() => {
      void attemptOauthAutoCompletion();
    }, 2000);
  };

  useEffect(() => {
    if (!shouldStartOauthAutoPolling) {
      stopOauthAutoPolling();
      return;
    }
    startOauthAutoPolling();
  }, [shouldStartOauthAutoPolling]);

  const startOauth = async (entry: ProviderAuthEntry, methodIndex?: number, answer?: ProviderAnswers) => {
    if (actionDisabled) return;
    if (!Number.isInteger(methodIndex) || methodIndex === undefined) {
      setLocalError(t("provider_setup.no_oauth", { provider: entry.name }));
      return;
    }
    setLocalError(null);
    setOauthCodeInput("");
    setOauthSession(null);
    setOauthCodeCopied(false);
    setOauthBrowserOpened(false);
    abandonAttempt();
    const generation = startGeneration.current;
    try {
      const started = await props.onSelect(entry.id, methodIndex, answer);
      if (generation !== startGeneration.current) { started.cancel?.(); return; }
      const selectedMethod = entry.methods.find((method) => method.methodIndex === methodIndex);
      if (!selectedMethod) {
        throw new Error(t("provider_setup.method_unavailable", { provider: entry.name }));
      }
      const nextSession: ProviderOAuthSession = {
        providerId: entry.id,
        ...started,
        methodLabel: selectedMethod.label,
      };
      activeAttempt.current = nextSession;
      setOauthSession(nextSession);

      if (started.attemptID) {
        setView(started.authorization.method === "code" ? "oauth-code" : "oauth-auto");
        await openOauthUrl(started.authorization.url);
        return;
      }
      if (started.authorization.method === "code") {
        await openOauthUrl(started.authorization.url);
        setView("oauth-code");
        return;
      }

      if (!isOpenAiHeadlessMethod(selectedMethod)) {
        await openOauthUrl(started.authorization.url);
      }

      setView("oauth-auto");
    } catch (error) {
      const message = error instanceof Error ? error.message : t("provider_setup.oauth_start_failed");
      setLocalError(message);
    }
  };

  const handleMethodSelect = async (method: ProviderAuthMethod, entry = selectedEntry) => {
    if (!entry || actionDisabled) return;
    setLocalError(null);

    setSelectedMethod(method);
    setFormInputs({});
    if (method.type === "oauth") {
      const form = providerFormState(method.form, {});
      if (form.visible.length) { setView("fields"); return; }
      await startOauth(entry, method.methodIndex, method.form ? form.answer : undefined);
      return;
    }

    if (method.type === "cloud") return;
    if (method.type === "external") { setView("external"); return; }

    setView("api");
  };

  const handleEntrySelect = (entry: ProviderAuthEntry) => {
    if (actionDisabled) return;
    setLocalError(null);
    setSelectedProviderId(entry.id);
    returnProviderIdRef.current = entry.id;

    if (entry.methods.length === 1) {
      void handleMethodSelect(entry.methods[0], entry);
      return;
    }

    if (entry.methods.length > 1) {
      setView("method");
      return;
    }

    setLocalError(t("provider_setup.no_methods", { provider: entry.name }));
  };

  const handleApiSubmit = async () => {
    if (!selectedEntry || actionDisabled || !form.ready) return;

    const trimmed = (apiKeyField.current?.take() ?? "").trim();
    if (!trimmed) {
      setLocalError(t("provider_setup.key_required"));
      return;
    }

    setLocalError(null);
    try {
      await props.onSubmitApiKey(selectedEntry.id, trimmed, selectedMethod?.form ? form.answer : undefined);
      void reportActivationEvent("own_provider");
      toast.success(props.replacing !== undefined ? t("provider_setup.key_replaced") : t("provider_setup.provider_connected", { provider: selectedEntry.name }), {
        description: t(props.renderPicker ? "provider_setup.key_saved_device" : "provider_setup.key_saved_opencode"),
      });
      props.onClose();
      props.onConnected?.(selectedEntry.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : t("provider_setup.key_save_failed");
      setLocalError(message);
    }
  };

  const copyClaudeCommand = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setLocalError(t("provider_setup.clipboard_run_command", { command: CLAUDE_CODE_SIGN_IN_COMMAND }));
      return;
    }
    try {
      await navigator.clipboard.writeText(CLAUDE_CODE_SIGN_IN_COMMAND);
      setClaudeCommandCopied(true);
    } catch {
      setLocalError(t("provider_setup.copy_command_failed", { command: CLAUDE_CODE_SIGN_IN_COMMAND }));
    }
  };

  const openClaudeInstall = () => openExternalUrl(claudeAgentProblem(props.claudeAgent)?.url ?? CLAUDE_CODE_SETUP_URL);

  const handleClaudeConnect = async () => {
    const connect = claudeCanSignIn ? props.onSignInClaudeAgent : props.onConnectClaudeAgent;
    if (!connect || claudeBusy || actionDisabled) return;
    setLocalError(null);
    try {
      const result = await connect();
      if (typeof result !== "string") return;
      void reportActivationEvent("own_provider");
      toast.success(result);
      props.onClose();
      props.onConnected?.(CLAUDE_AGENT_PROVIDER_ID);
    } catch {
    }
  };

  const handleOauthCodeSubmit = async () => {
    if (!selectedEntry || !oauthSession || actionDisabled) return;

    const trimmed = oauthCodeInput.trim();
    if (!trimmed) {
      setLocalError(t("provider_setup.code_required"));
      return;
    }

    await submitOauth(selectedEntry.id, oauthSession.methodIndex, trimmed);
  };

  const handleBack = () => {
    abandonAttempt();
    if (resolvedView === "oauth-code" || resolvedView === "oauth-auto") {
      if ((selectedEntry?.methods.length ?? 0) > 1) {
        setView("method");
      } else {
        resetState();
      }
      setOauthSession(null);
      setOauthCodeInput("");
      setOauthCodeCopied(false);
      setOauthBrowserOpened(false);
      setLocalError(null);
      return;
    }

    if (resolvedView === "external" && (selectedEntry?.methods.length ?? 0) > 1) {
      setView("method");
      setLocalError(null);
      return;
    }

    if ((resolvedView === "api" || resolvedView === "fields") && (selectedEntry?.methods.length ?? 0) > 1) {
      setView("method");
      apiKeyField.current?.clear();
    setHasApiKey(false);
      setLocalError(null);
      return;
    }
    resetState();
  };

  const submittingLabel = () => {
    if (!props.submitting) return null;
    if (resolvedView === "api") return t("provider_setup.saving_key");
    if (resolvedView === "oauth-code") return t("provider_setup.verifying_code");
    if (resolvedView === "oauth-auto") return t("provider_setup.waiting_oauth");
    return t("provider_setup.opening_auth");
  };

  const stepEntryIndex = (delta: number) => {
    const total = filteredEntries.length;
    if (total <= 0) {
      setActiveEntryIndex(0);
      return;
    }
    setActiveEntryIndex((current) => {
      const normalized = ((current % total) + total) % total;
      return (normalized + delta + total) % total;
    });
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (resolvedView !== "list") return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      stepEntryIndex(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      stepEntryIndex(-1);
      return;
    }
    if (event.key === "Enter") {
      const nativeEvent = event.nativeEvent as globalThis.KeyboardEvent & { keyCode?: number };
      if (nativeEvent.isComposing || nativeEvent.keyCode === 229) {
        return;
      }
      const entry = filteredEntries[activeEntryIndex];
      if (!entry) return;
      event.preventDefault();
      handleEntrySelect(entry);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      handleClose();
    }
  };

  const methodDescription = (entry: ProviderAuthEntry, method: ProviderAuthMethod) => {
    const label = methodLabel(method).toLowerCase();
    if (isOpenAiProvider(entry.id, entry.name) && (label.includes("headless") || label.includes("device"))) {
      return t("provider_setup.device_flow");
    }
    if (method.methodID === "chatgpt-token-sharing") return t("provider_setup.chatgpt_subscription");
    if (method.type === "oauth") {
      return t("provider_setup.finish_in_browser");
    }
    if (method.type === "cloud") return t("provider_setup.managed");
    if (method.type === "external") return t("provider_setup.claude_plan");
    if (isOpencodeZenProvider(entry.id)) {
      return t("provider_setup.zen_method");
    }
    return t("provider_setup.secret_hint");
  };

  const isFallback = (entry: ProviderAuthEntry, method: ProviderAuthMethod) =>
    entry.id === "openai" && (method.methodID === "chatgpt-headless"
      || (method.methodID === "chatgpt-browser" && entry.methods.some(item => item.methodID === "chatgpt-token-sharing")));

  const renderMethod = (method: ProviderAuthMethod) => {
    const entry = selectedEntry;
    if (!entry) return null;
    return (
      <button
        key={`${entry.id}-${method.type}-${method.methodIndex ?? method.label}`}
        type="button"
        className={`w-full rounded-xl border px-4 py-3.5 text-left transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed ${
          method.type === "oauth"
            ? "border-indigo-5/40 bg-indigo-3/20 hover:bg-indigo-4/30 shadow-sm"
            : "border-gray-5/50 bg-gray-2 hover:bg-gray-3/50 shadow-sm"
        }`}
        onClick={() => void handleMethodSelect(method)}
        disabled={actionDisabled}
      >
        <div className="text-sm font-medium text-gray-12">{displayMethodLabel(method)}</div>
        <div className="mt-1 text-xs text-gray-10">{methodDescription(entry, method)}</div>
      </button>
    );
  };

  const searchText = searchQuery.trim().toLowerCase();
  const showIncludedAuto = !props.hideOpenWorkModelsDeviceRow && Boolean(props.openWorkModelsState || props.connectedProviderIds.includes("openwork-free"))
    && (!searchText || "openwork models auto free".includes(searchText));
  const showRetiredZen = showsRetiredOpencodeZen({ providerIds: entries.map((entry) => entry.id), query: searchText });

  const entrySubtitle = (entry: ProviderAuthEntry) => {
    if (entry.connected) {
      const access = props.accounts?.get(entry.id);
      const active = access?.accounts[0];
      if (active) return active.needsAuth ? t("provider_setup.connection_attention") : accountMethod(entry.id, active);
      return t(access?.environment ? "settings.ai.environment_credential" : "settings.ai.configured_here");
    }
    const oauth = entry.methods.some((method) => method.type === "oauth");
    const apiKey = entry.methods.some((method) => method.type === "api");
    const external = entry.methods.some((method) => method.type === "external");
    const signIn = external ? t("provider_setup.claude_code_signin") : isOpenAiProvider(entry.id, entry.name) ? t("provider_setup.chatgpt_signin") : isAnthropicProvider(entry.id, entry.name) ? t("provider_setup.claude_signin") : t("provider_setup.signin");
    const how = (oauth || external) && apiKey ? t("provider_setup.signin_or_key", { signIn }) : external ? signIn : oauth ? t("provider_setup.browser_signin", { signIn }) : t("provider_setup.paste_key");
    return props.organizationProviderIds?.has(entry.id) ? t("provider_setup.also_available", { method: how, organization: props.organizationName || t("settings.ai.your_organization") }) : how;
  };

  const renderEntry = (entry: ProviderAuthEntry, index: number) => {
    const active = index === activeEntryIndex;
    return (
      <button
        key={entry.id}
        type="button"
        data-provider-id={entry.id}
        ref={(element) => {
          if (element) providerButtonsRef.current.set(entry.id, element);
          else providerButtonsRef.current.delete(entry.id);
        }}
        className={`group flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${active ? "bg-dls-hover" : "hover:bg-dls-hover/60"}`}
        disabled={actionDisabled}
        aria-current={active ? "true" : undefined}
        onMouseEnter={() => setActiveEntryIndex(index)}
        onFocus={() => setActiveEntryIndex(index)}
        onClick={() => handleEntrySelect(entry)}
      >
        <ProviderTile providerId={entry.id} name={entry.name} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-dls-text">{entry.name}</div>
          <div className="line-clamp-2 text-xs text-muted-foreground">{entrySubtitle(entry)}</div>
        </div>
        {entry.connected ? null : (
          <span className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${active ? "bg-dls-text text-dls-surface" : "text-muted-foreground"}`}>
            {t("activation.action_connect")}
          </span>
        )}
      </button>
    );
  };

  if (props.replacing === undefined && props.renderPicker && props.open && resolvedView === "list") {
    return props.renderPicker({
      personal: entries, error: errorMessage ?? null, onClose: handleClose, onConnected: props.onConnected,
      onPersonal: id => {
        const entry = entries.find(item => item.id === id);
        if (entry) handleEntrySelect(entry);
      },
    });
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        initialFocus={() => isMobile ? titleRef.current : searchInputRef.current ?? titleRef.current}
        className="flex max-h-[min(680px,calc(100dvh-2rem))] min-h-0 w-[calc(100vw-2rem)] max-w-[34rem] flex-col overflow-hidden sm:max-w-[34rem]">
        <DialogHeader className="pr-8">
          <DialogTitle ref={titleRef} tabIndex={-1}>{t(props.replacing !== undefined ? "provider_setup.replace_api_key" : props.renderPicker ? "provider_setup.add_personal" : "models.connect_provider")}</DialogTitle>
          {props.replacing === undefined && !props.renderPicker ? <DialogDescription className="text-pretty">
            {t("provider_setup.device_only")}{props.organizationName ? ` ${t("provider_setup.org_already_included", { organization: props.organizationName })}` : ""}
          </DialogDescription> : null}
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4">
          {props.replacing !== undefined && entries.length === 0 && !errorMessage && !props.loading ? (
            <p role="alert">{t("provider_setup.key_unavailable")}</p>
          ) : errorMessage ? (
            <div className="rounded-xl border border-red-7/30 bg-red-1/40 px-3 py-2 text-xs text-red-11">
              {errorMessage}
            </div>
          ) : props.loading ? (
            <div className="rounded-xl border border-gray-6 bg-gray-1/60 px-4 py-3 text-sm text-gray-10 animate-pulse">
              {t("provider_setup.loading")}
            </div>
          ) : null}

          {!props.loading ? (
            <div className="-mr-1 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
              {resolvedView === "list" && props.replacing === undefined ? (
                <div className="space-y-4" role="presentation" onKeyDown={handleListKeyDown}>
                  <div className="sticky top-0 z-10 bg-background pb-1">
                    <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
                    <input
                      ref={searchInputRef}
                      type="search"
                      aria-label={t("settings.ai.picker_search")}
                      placeholder={t("provider_setup.filter")}
                      value={searchQuery}
                      onChange={(event) => {
                        setSearchQuery(event.currentTarget.value);
                        setActiveEntryIndex(0);
                      }}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      disabled={actionDisabled}
                      className="h-10 w-full rounded-xl border border-dls-border bg-dls-surface pl-9 pr-3 text-base text-dls-text placeholder:text-muted-foreground transition-colors focus:border-gray-8 focus:outline-none lg:text-[13px]"
                    />
                  </div>

                  {showIncludedAuto || connectedCount ? (
                    <div role="group" aria-labelledby="connect-provider-device">
                      <ProviderSectionLabel id="connect-provider-device" count={connectedCount + Number(showIncludedAuto)}>{t("settings.ai.this_device")}</ProviderSectionLabel>
                      {showIncludedAuto ? (
                        <div className="flex items-center gap-3 rounded-xl px-2 py-2" data-testid="included-openwork-provider">
                          <ProviderTile providerId="openwork" size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-dls-text">OpenWork Models</div>
                            <div className="line-clamp-2 text-xs text-muted-foreground">{autoProviderSubtitle()}</div>
                          </div>
                          {props.openWorkModelsState === "off" || props.openWorkModelsState === "unavailable" ? (
                            <ProviderStatus tone="neutral">{t(props.openWorkModelsState === "off" ? "settings.ai.turned_off" : "settings.ai.unavailable")}</ProviderStatus>
                          ) : null}
                        </div>
                      ) : null}
                      {filteredEntries.slice(0, connectedCount).map((entry, index) => renderEntry(entry, index))}
                    </div>
                  ) : null}

                  {filteredEntries.length > connectedCount ? (
                    <div role="group" aria-labelledby="connect-provider-available">
                      <ProviderSectionLabel id="connect-provider-available" count={filteredEntries.length - connectedCount}>{t("provider_setup.available")}</ProviderSectionLabel>
                      {filteredEntries.slice(connectedCount).map((entry, offset) => renderEntry(entry, connectedCount + offset))}
                    </div>
                  ) : null}

                  {showRetiredZen ? (
                    <div className="flex items-center gap-3 rounded-xl px-2 py-2" data-testid="retired-opencode-zen">
                      <ProviderTile providerId="opencode" name="OpenCode Zen" size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-dls-text">OpenCode Zen</div>
                        <div className="line-clamp-2 text-xs text-muted-foreground">{t("provider_setup.zen_retired")}</div>
                      </div>
                      <ProviderStatus tone="locked">{t("provider_setup.no_longer_offered")}</ProviderStatus>
                    </div>
                  ) : null}

                  {!filteredEntries.length && !showIncludedAuto && !showRetiredZen ? (
                    <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                      {t(entries.length ? "settings.ai.picker_no_matches" : "provider_setup.no_providers")}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {resolvedView === "method" && selectedEntry ? (
                <div className="rounded-xl border border-gray-6/40 bg-gray-2/50 shadow-sm p-5 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-gray-12">{selectedEntry.name}</div>
                      <div className="text-xs text-gray-10 mt-1">{t("provider_setup.choose_method")}</div>
                    </div>
                    <Button variant="outline" onClick={handleBack} disabled={actionDisabled}>
                      {t("common.back")}
                    </Button>
                  </div>
                  <div className="grid gap-2">
                    {selectedEntry.methods.filter(method => !isFallback(selectedEntry, method)).map(renderMethod)}
                    {selectedEntry.methods.some(method => isFallback(selectedEntry, method)) && (
                      <details className="text-sm">
                        <summary className="cursor-pointer py-2 text-muted-foreground">{t("provider_setup.signin_trouble")}</summary>
                        <div className="grid gap-2">{selectedEntry.methods.filter(method => isFallback(selectedEntry, method)).map(renderMethod)}</div>
                      </details>
                    )}
                  </div>
                </div>
              ) : null}

              {resolvedView === "external" && selectedEntry && props.claudeAgent ? (
                <div className="space-y-4" data-testid="claude-code-setup">
                  <div className="flex items-center gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-[11px] border border-gray-5/60 bg-gray-1 shadow-sm overflow-hidden">
                      <ProviderIcon providerId={selectedEntry.id} size={20} className="text-gray-12" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-gray-12 truncate">{CLAUDE_CODE_NAME}</div>
                      <div className="text-xs text-gray-10">{t(claudeCanSignIn ? "provider_setup.claude_plan_display" : "provider_setup.claude_signin_first")}</div>
                    </div>
                  </div>
                  {claudeSigningIn ? (
                    <div className="rounded-xl border border-gray-6/70 bg-gray-2/40 p-3 flex items-center gap-3" role="status" data-testid="claude-code-waiting">
                      <Loader2 className="size-4 shrink-0 animate-spin text-gray-10" aria-hidden />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-gray-12">{t("provider_setup.continue_browser")}</div>
                        <div className="text-xs text-gray-10 text-pretty">{t("provider_setup.claude_finish_browser")}</div>
                      </div>
                      <Button variant="outline" size="sm" className="shrink-0" onClick={() => void props.onCancelClaudeAgentSignIn?.()}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  ) : claudeMissing ? (
                    <div className="rounded-xl border border-gray-6/70 bg-gray-2/40 p-3" role="status" data-testid="claude-code-missing">
                      <div className="text-sm text-gray-12">{t("provider_setup.claude_missing")}</div>
                      <div className="text-xs text-gray-10 text-pretty">{t("provider_setup.claude_install_hint")}</div>
                    </div>
                  ) : claudeCanSignIn ? (claudeFound && !claudeChecking ? (
                    <div className="flex items-center gap-2 text-xs text-gray-10" role="status" data-testid="claude-code-found">
                      <Check className="size-3.5 text-green-11" aria-hidden />
                      {t("provider_setup.claude_installed")}
                    </div>
                  ) : null) : (
                    <div className="rounded-xl border border-gray-6/70 bg-gray-2/40 p-3 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-gray-9">{t("provider_setup.signin_command")}</div>
                        <div className="text-sm text-gray-12 font-mono break-all">{CLAUDE_CODE_SIGN_IN_COMMAND}</div>
                      </div>
                      <Button variant="outline" size="sm" className="shrink-0" onClick={() => void copyClaudeCommand()}>
                        {t(claudeCommandCopied ? "provider_setup.copied" : "provider_setup.copy")}
                      </Button>
                    </div>
                  )}
                  {claudeMissing || (claudeCanSignIn && claudeInstalled === true) ? null : (
                    <Button variant="link" className="h-auto gap-1 p-0 text-xs" onClick={() => void openClaudeInstall()}>
                      {t("provider_setup.claude_install")}
                      <ArrowUpRight className="size-3.5" aria-hidden />
                    </Button>
                  )}
                </div>
              ) : null}

              {resolvedView === "api" && selectedEntry ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-[11px] border border-gray-5/60 bg-gray-1 shadow-sm overflow-hidden">
                      <ProviderIcon providerId={selectedEntry.id} size={20} className="text-gray-12" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-gray-12 truncate">{selectedEntry.name}</div>
                      <div className="text-[11px] text-gray-9 font-mono truncate">{selectedEntry.id}</div>
                    </div>
                  </div>
                  <div className="text-xs text-gray-10">
                    {isOpencodeZenProvider(selectedEntry.id)
                      ? t("provider_setup.zen_api_hint")
                      : props.replacing !== undefined ? t("provider_setup.replace_hint", { account: props.replacing || selectedEntry.name })
                      : t("provider_setup.paste_to_connect")}
                  </div>
                  {isOpencodeZenProvider(selectedEntry.id) ? (
                    <div className="rounded-lg border border-indigo-5/30 bg-indigo-3/15 px-3 py-2.5 text-xs text-indigo-12 space-y-1.5">
                      <div>
                        {t("provider_setup.zen_description")}
                      </div>
                      <button
                        type="button"
                        className="text-indigo-11 hover:text-indigo-12 underline underline-offset-2 font-medium"
                        onClick={() => void openExternalUrl(OPENCODE_ZEN_KEY_URL)}
                      >
                        {t("provider_setup.get_key")}
                      </button>
                    </div>
                  ) : null}
                  {formFields}
                  <SecretTextInput
                    id="provider-auth-api-key"
                    label={t("settings.ai.api_key")}
                    placeholder={isOpencodeZenProvider(selectedEntry.id) ? "ock_..." : "sk-..."}
                    handleRef={apiKeyField}
                    onValueChange={(next) => {
                      setHasApiKey(next);
                      if (next && localError) setLocalError(null);
                    }}
                    onSubmit={() => void handleApiSubmit()}
                    disabled={actionDisabled}
                  />
                  {selectedEntry.env.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-9">
                      {t("provider_setup.env_vars")}
                      {selectedEntry.env.map((envVar) => (
                        <span
                          key={envVar}
                          className="rounded-md bg-gray-3/40 px-1.5 py-0.5 font-mono text-[10px] text-gray-11"
                        >
                          {envVar}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}


              {resolvedView === "fields" && selectedEntry && selectedMethod && <form className="space-y-3" onSubmit={event => {
                event.preventDefault();
                if (form.ready) void startOauth(selectedEntry, selectedMethod.methodIndex, form.answer);
              }}>
                {formFields}
                <Button type="submit" disabled={!form.ready || actionDisabled}>{t("provider_setup.continue_signin")}</Button>
              </form>}
              {isOauthView && selectedEntry && oauthSession?.attemptID && <NativeOAuthPanel key={oauthSession.attemptID}
                name={selectedEntry.name} session={oauthSession}
                check={code => props.onSubmitOAuth(oauthSession.providerId, oauthSession.methodIndex, code, oauthSession.attemptID)}
                openBrowser={() => openOauthUrl(oauthSession.authorization.url)}
                onBack={handleBack} onConnected={() => { activeAttempt.current = null; handleClose(); props.onConnected?.(selectedEntry.id); }} />}
              {resolvedView === "oauth-code" && selectedEntry && oauthSession && !oauthSession.attemptID ? (
                <div className="rounded-xl border border-gray-6/40 bg-gray-2/50 shadow-sm p-5 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-gray-12">{selectedEntry.name}</div>
                      <div className="text-xs text-gray-10 mt-1">{t("provider_setup.oauth_finish_code")}</div>
                    </div>
                    <Button variant="outline" onClick={handleBack} disabled={actionDisabled}>
                      {t("common.back")}
                    </Button>
                  </div>
                  <div className="text-xs text-gray-9">
                    {t("provider_setup.oauth_code_hint")}
                  </div>
                  {oauthInstructions ? (
                    <div className="rounded-lg border border-gray-6/60 bg-gray-1/60 px-3 py-2 text-[11px] text-gray-9 font-mono break-all">
                      {oauthInstructions}
                    </div>
                  ) : null}
                  <TextInput
                    className="text-base lg:text-sm"
                    label={t("provider_setup.authorization_code")}
                    type="text"
                    placeholder={t("provider_setup.paste_code")}
                    value={oauthCodeInput}
                    onChange={(event) => {
                      setOauthCodeInput(event.currentTarget.value);
                      if (localError) setLocalError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      void handleOauthCodeSubmit();
                    }}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    disabled={actionDisabled}
                  />
                  <div className="flex items-center justify-between gap-3">
                    <Button
                      variant="outline"
                      onClick={() => {
                        void openOauthUrl(oauthSession.authorization.url ?? "");
                      }}
                    >
                      {t("provider_setup.open_browser_again")}
                    </Button>
                    <Button
                      onClick={() => void handleOauthCodeSubmit()}
                      disabled={actionDisabled || !oauthCodeInput.trim()}
                    >
                      {t(props.submitting ? "provider_setup.verifying" : "provider_setup.complete_connection")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {resolvedView === "oauth-auto" && selectedEntry && oauthSession && !oauthSession.attemptID ? (
                <div className="rounded-xl border border-gray-6/40 bg-gray-2/50 shadow-sm p-5 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-gray-12">{selectedEntry.name}</div>
                      <div className="text-xs text-gray-10 mt-1">{t("provider_setup.waiting_browser")}</div>
                    </div>
                    <Button variant="outline" onClick={handleBack} disabled={actionDisabled}>
                      {t("common.back")}
                    </Button>
                  </div>
                  {isOpenAiHeadlessSession ? (
                    <div className="space-y-2 text-xs text-gray-9">
                      <div>{t("provider_setup.device_code_instruction")}</div>
                      <div>{t("provider_setup.device_auth_instruction")}</div>
                      <div>{t("provider_setup.device_auth_path")}</div>
                      <div>{t("provider_setup.device_open_instruction")}</div>
                    </div>
                  ) : (
                    <div className="text-xs text-gray-9">
                      {t("provider_setup.signin_new_tab")}
                    </div>
                  )}
                  {oauthDisplayCode ? (
                    <div className="rounded-xl border border-gray-6/70 bg-gray-2/40 p-3 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-[10px] uppercase tracking-wide text-gray-8">{t("provider_setup.confirmation_code")}</div>
                        <div className="text-sm text-gray-12 font-mono break-all">{oauthDisplayCode}</div>
                      </div>
                      <Button variant="outline" size="sm" className="shrink-0" onClick={() => void copyOauthDisplayCode()}>
                        {t(oauthCodeCopied ? "provider_setup.copied" : "provider_setup.copy")}
                      </Button>
                    </div>
                  ) : null}
                  {isOpenAiHeadlessSession && !oauthBrowserOpened ? (
                    <div className="flex items-center gap-2 text-xs text-gray-9">
                      <span>{t("provider_setup.device_checks_start")}</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-gray-9">
                      <Loader2 size={14} className={props.submitting || pollingBusy || oauthAutoBusy ? "animate-spin" : ""} />
                      <span>{t("provider_setup.checking_connection")}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <Button
                      variant="outline"
                      onClick={() => {
                        void openOauthUrl(oauthSession.authorization.url ?? "");
                      }}
                    >
                      {isOpenAiHeadlessSession
                        ? oauthBrowserOpened
                          ? t("provider_setup.reopen_browser")
                          : t("provider_setup.open_browser")
                        : t("provider_setup.open_browser_again")}
                    </Button>
                    <div className="text-[11px] text-gray-9 text-right">
                      {t("provider_setup.closes_on_connection")}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {resolvedView === "list" ? (
          <DialogFooter className="shrink-0 flex-row items-center justify-between gap-3 sm:flex-row sm:justify-between">
            {props.organizationProviderCount !== undefined ? (
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                {props.organizationName ? <OrganizationMark name={props.organizationName} size="sm" /> : null}
                <span className="truncate" title={t("provider_setup.included_count", { count: props.organizationProviderCount, organization: props.organizationName || t("settings.ai.your_organization") })}>{t("provider_setup.included_short", { count: props.organizationProviderCount, organization: props.organizationName || t("settings.ai.your_organization") })}</span>
                {props.onOpenDen ? <><span aria-hidden>·</span><button type="button" className="shrink-0 font-medium text-dls-text underline-offset-2 hover:underline" onClick={props.onOpenDen}>{t("provider_setup.manage_den")}</button></> : null}
              </div>
            ) : <span className="text-xs text-muted-foreground">{props.submitting ? submittingLabel() : t("provider_setup.keys_stay")}</span>}
            <div className="hidden shrink-0 items-center gap-1 sm:flex" aria-hidden>
              {["↑↓", "↵", "esc"].map((key) => <kbd key={key} className="rounded-md border border-dls-border bg-dls-surface px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground">{key}</kbd>)}
            </div>
          </DialogFooter>
        ) : (
        <DialogFooter className="shrink-0 flex-col gap-3 sm:flex-col sm:justify-start">
          <div className="min-h-[16px] text-xs text-gray-10">
            {props.submitting ? submittingLabel() : null}
          </div>
          <div className="flex w-full items-center gap-2">
            {props.replacing === undefined && (resolvedView === "api" || resolvedView === "fields" || resolvedView === "external") && selectedEntry ? (
              <Button variant="outline" onClick={handleBack} disabled={actionDisabled || (resolvedView === "external" && (claudeChecking || claudeSigningIn))}>
                <ChevronLeft className="size-4" />
                {t("common.back")}
              </Button>
            ) : null}
            <div className="flex-1" />
            <DialogClose
              disabled={actionDisabled}
              render={<Button variant="outline" disabled={actionDisabled} />}
            >
              {t("common.close")}
            </DialogClose>
            {resolvedView === "api" && selectedEntry ? (
              <Button onClick={handleApiSubmit} disabled={actionDisabled || !hasApiKey || !form.ready}>
                {props.submitting ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("common.saving")}
                  </>
                ) : (
                  t(props.replacing !== undefined ? "provider_setup.replace_key" : "provider_setup.save_key")
                )}
              </Button>
            ) : null}
            {resolvedView === "external" && selectedEntry && props.claudeAgent && claudeMissing ? (
              <Button data-testid="claude-code-install" onClick={() => void openClaudeInstall()}>
                {t("provider_setup.claude_get")}
                <ArrowUpRight className="size-4" aria-hidden />
              </Button>
            ) : resolvedView === "external" && selectedEntry && props.claudeAgent ? (
              <Button data-testid="claude-code-connect" onClick={() => void handleClaudeConnect()} disabled={actionDisabled || claudeBusy || !(claudeCanSignIn || props.onConnectClaudeAgent)} aria-busy={claudeChecking || claudeSigningIn}>
                {claudeSigningIn ? t("settings.ai.waiting_for_sign_in") : claudeChecking ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("provider_setup.claude_checking")}
                  </>
                ) : t(claudeCanSignIn && claudeError ? "settings.ai.sign_in_again" : claudeAgentConnected(props.claudeAgent) ? "provider_setup.check_again" : "activation.action_connect")}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
