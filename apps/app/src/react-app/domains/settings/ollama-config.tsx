/** @jsxImportSource react */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Download, Loader2, Lock, RefreshCw, XCircle } from "lucide-react";

import type { PersonalProviderTest } from "@openwork/types/personal-provider-test";
import { PersonalProviderTestFields } from "../connections/provider-auth/personal-provider-test";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatFileSize } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  fetchOllamaModelCapabilities,
  fetchOllamaSyncInput,
  OLLAMA_PROVIDER_CONFIG,
  type LocalProviderInstallInput,
  type LocalProviderSyncInput,
} from "./openai-image-extension";
import { registerExtensionConfig, type ExtensionConfigContext } from "./extension-registry";

const ollamaConfigFactory = (ctx: ExtensionConfigContext) => (
  <OllamaConfig
    busy={ctx.localProvider.busy}
    status={ctx.localProvider.status}
    error={ctx.localProvider.error}
    onInstall={ctx.localProvider.onInstall}
    onSync={ctx.localProvider.onSync}
  />
);

registerExtensionConfig("openwork.ollama.settings", ollamaConfigFactory);
registerExtensionConfig("ollama", ollamaConfigFactory);

type OllamaModel = {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details: {
    parent_model: string;
    format: string;
    family: string;
    families: string[];
    parameter_size: string;
    quantization_level: string;
  };
};

type OllamaStatus = "checking" | "running" | "unreachable";

function useOllamaModels() {
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["ollama", "tags"],
    queryFn: async (): Promise<{ status: "running" | "unreachable"; models: OllamaModel[] }> => {
      try {
        const response = await fetch(`${OLLAMA_PROVIDER_CONFIG.baseURL.replace("/v1", "")}/api/tags`, {
          signal: AbortSignal.timeout(3000),
        });

        if (!response.ok) {
          return { status: "unreachable", models: [] };
        }

        const data = await response.json();

        return { status: "running", models: Array.isArray(data?.models) ? data.models : [] };
      } catch {
        return { status: "unreachable", models: [] };
      }
    },
    refetchOnWindowFocus: false,
  });

  const status: OllamaStatus = isFetching ? "checking" : (data?.status ?? "unreachable");

  return { data, isFetching, refetch, status };
}

type PullProgressUpdate = {
  status: string;
  completed?: number;
  total?: number;
};

type PullProgressState = PullProgressUpdate & {
  modelName: string;
};

async function pullOllamaModel(
  modelName: string,
  onProgress: (update: PullProgressUpdate) => void,
): Promise<boolean> {
  try {
    const response = await fetch(`${OLLAMA_PROVIDER_CONFIG.baseURL.replace("/v1", "")}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: modelName, stream: true }),
    });
    if (!response.ok || !response.body) return false;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.status) {
            onProgress({
              status: parsed.status,
              completed: typeof parsed.completed === "number" ? parsed.completed : undefined,
              total: typeof parsed.total === "number" ? parsed.total : undefined,
            });
          }
          if (parsed.error) {
            onProgress({ status: `Error: ${parsed.error}` });
            return false;
          }
        } catch {
        }
      }
    }
    return true;
  } catch (error) {
    onProgress({ status: `Pull failed: ${error instanceof Error ? error.message : String(error)}` });
    return false;
  }
}

function usePullOllamaModel(options: { onSuccess?: (model: string) => void } = {}) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<PullProgressState | null>(null);

  const { mutateAsync: pullModel, isPending: isPulling } = useMutation({
    mutationFn: async (modelName: string) => {
      const model = modelName.trim();
      
      if (!model) {
        throw new Error("Model name is required.");
      }

      let latestProgress: PullProgressUpdate = { status: "Starting pull..." };
      const updateProgress = (update: PullProgressUpdate) => {
        latestProgress = update;
        setProgress((current) => ({
          modelName: model,
          status: update.status,
          completed: update.completed ?? current?.completed,
          total: update.total ?? current?.total,
        }));
      };

      updateProgress(latestProgress);
      const ok = await pullOllamaModel(model, updateProgress);

      if (!ok) {
        if (latestProgress.status === "Starting pull...") {
          setProgress({ modelName: model, status: `Failed to pull ${model}.` });
        }
        throw new Error(`Failed to pull ${model}.`);
      }

      return model;
    },
    onSuccess: async (model) => {
      await queryClient.invalidateQueries({ queryKey: ["ollama", "tags"] });
      setProgress(null);
      options.onSuccess?.(model);
    },
  });

  return { pullModel, isPulling, progress };
}

export function LocalModelsBlocked({ organizationName }: { organizationName?: string }) {
  return (
    <PublicPart path="settings.providers.local.blocked" value={{}}>
      <Card variant="outline" size="sm" data-testid="local-models-blocked">
        <CardHeader>
          <CardTitle>Configuration</CardTitle>
        </CardHeader>
        <CardContent>
          <Empty className="flex-none p-6" variant="ghost">
            <EmptyHeader>
              <EmptyMedia variant="icon"><Lock /></EmptyMedia>
              <EmptyTitle>Local models are off</EmptyTitle>
              <EmptyDescription>
                {organizationName ? `${organizationName} turned off Ollama and LM Studio.` : "Your organization turned off Ollama and LM Studio."} An admin can turn them on in AI Gateway.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </CardContent>
      </Card>
    </PublicPart>
  );
}

export type OllamaConfigProps = {
  onTestProvider?: PersonalProviderTest;
  busy: boolean;
  status: string | null;
  error: string | null;
  onInstall: (input: LocalProviderInstallInput) => void | Promise<void>;
  onSync: (input: LocalProviderSyncInput) => void | Promise<void>;
};

export function OllamaConfig(props: OllamaConfigProps) {
  const [selectedModel, setSelectedModel] = useState("");
  const [customModel, setCustomModel] = useState(OLLAMA_PROVIDER_CONFIG.defaultModelId);
  const [pullDialogOpen, setPullDialogOpen] = useState(false);
  const [setDefault, setSetDefault] = useState(true);
  const [checkingCapabilities, setCheckingCapabilities] = useState(false);
  const [lastAction, setLastAction] = useState<"install" | "sync" | null>(null);


  const { data, isFetching, refetch, status } = useOllamaModels();
  const { isPulling, pullModel, progress } = usePullOllamaModel({
    onSuccess: setSelectedModel,
  });
  useLayoutProtection(pullDialogOpen || isPulling || checkingCapabilities);

  const activeModelId = isPulling ? customModel.trim() : selectedModel;

  useEffect(() => {
    if (!selectedModel && data?.models?.[0]) {
      setSelectedModel(data.models[0].name);
    }
  }, [data, selectedModel]);

  const handlePull = async () => {
    const model = customModel.trim();

    if (!model) { 
      return; 
    }

    setPullDialogOpen(false);
    
    try {
      await pullModel(model);
    } catch {
    }
  };

  const handleInstall = () => {
    if (!activeModelId) { 
      return; 
    }

    setLastAction("install");
    void (async () => {
      setCheckingCapabilities(true);
      try {
        const capabilities = await fetchOllamaModelCapabilities(activeModelId, OLLAMA_PROVIDER_CONFIG.baseURL);
        await props.onInstall({
          providerId: OLLAMA_PROVIDER_CONFIG.providerId,
          name: OLLAMA_PROVIDER_CONFIG.name,
          baseURL: OLLAMA_PROVIDER_CONFIG.baseURL,
          modelId: activeModelId,
          modelName: activeModelId,
          setDefault,
          ...capabilities,
        });
      } finally {
        setCheckingCapabilities(false);
      }
    })();
  };

  const working = props.busy || checkingCapabilities;

  const handleSync = () => {
    setLastAction("sync");
    void (async () => {
      setCheckingCapabilities(true);
      try {
        const input = await fetchOllamaSyncInput();
        void refetch();
        if (input) await props.onSync(input);
      } finally {
        setCheckingCapabilities(false);
      }
    })();
  };

  const header = (
    <CardHeader>
      <PublicPart path="settings.providers.ollama.heading" value={{ title: "Configuration", status }}>
        {({ title }) => <CardTitle>{title}</CardTitle>}
      </PublicPart>
      <PublicPart path="settings.providers.ollama.guidance" value={{ label: "Connect to a local Ollama instance and choose a model.", status }}>
        {({ label }) => <CardDescription>{label}</CardDescription>}
      </PublicPart>
      <PublicPart path="settings.providers.ollama.refresh" value={{ Icon: RefreshCw, disabled: isFetching }}>
        {({ Icon }) => (
          <CardAction>
            <Button variant="ghost" size="icon-sm" onClick={() => void refetch()} disabled={isFetching}>
              <Icon className={isFetching ? "animate-spin" : ""} />
            </Button>
          </CardAction>
        )}
      </PublicPart>
    </CardHeader>
  );
  const error = props.error ? (
    <PublicPart path="settings.providers.ollama.error" value={{}}>
      <Alert variant="destructive">
        <XCircle />
        <AlertDescription>{props.error}</AlertDescription>
      </Alert>
    </PublicPart>
  ) : null;

  if (status === "unreachable") {
    return (
      <Card variant="outline" size="sm">
        {header}
        <CardContent className="space-y-4">
          {error}

          <Empty className="flex-none p-6" variant="ghost">
            <PublicPart path="settings.providers.ollama.unreachable" value={{ title: "Ollama isn't installed or running" }}>
              {({ title }) => (
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Download />
                  </EmptyMedia>
                  <EmptyTitle>{title}</EmptyTitle>
                  <EmptyDescription>
                    Download and start Ollama to use open-source models in your workspace.
                  </EmptyDescription>
                </EmptyHeader>
              )}
            </PublicPart>
            <EmptyContent>
              <PublicPart path="settings.providers.ollama.download" value={{ label: "Download Ollama" }}>
                {({ label }) => (
                  <Button nativeButton={false} render={<a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer" />}>
                    {label}
                  </Button>
                )}
              </PublicPart>
            </EmptyContent>
          </Empty>
        </CardContent>
      </Card>
    );
  }

  const models = data?.models ?? [];
  const syncDisabled = working || isPulling;
  const installing = working && lastAction !== "sync";
  const installDisabled = working || isPulling || !activeModelId || status !== "running";
  const syncing = working && lastAction === "sync";
  return (
    <Card variant="outline" size="sm">
      {header}
      <CardContent className="space-y-4">
        {error}

        <PublicPart path="settings.providers.ollama.status" value={{ status, count: models.length }}>
          <Alert>
            {status === "checking" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <CheckCircle2 className="text-green-11!" />
            )}
            <AlertDescription>
              {status === "checking"
                ? "Checking Ollama..."
                : `Ollama running (${models.length} model${models.length === 1 ? "" : "s"})`}
            </AlertDescription>
          </Alert>
        </PublicPart>

        {status === "running" && models.length > 0 ? (
          <div className="flex flex-col gap-2">
            <PublicPart path="settings.providers.ollama.models" value={{ count: models.length }}>
              <FieldSet className="gap-3">
                <PublicPart path="settings.providers.ollama.models.heading" value={{ label: "Available models" }}>
                  {({ label }) => <FieldLegend variant="label">{label}</FieldLegend>}
                </PublicPart>
                <PublicPart path="settings.providers.ollama.models.guidance" value={{ label: "Select from models already loaded in Ollama." }}>
                  {({ label }) => <FieldDescription>{label}</FieldDescription>}
                </PublicPart>
                <ModelList value={selectedModel} onValueChange={setSelectedModel}>
                  {models.map((model) => (
                    <ModelListItem key={model.name} model={model} selected={selectedModel === model.name} />
                  ))}
                </ModelList>
                {props.onTestProvider && selectedModel ? <PersonalProviderTestFields key={selectedModel}
                  provider="ollama" model={selectedModel} check={props.onTestProvider} source="ollama" /> : null}
              </FieldSet>
            </PublicPart>
            {progress ? (
              <PullProgressRow progress={progress} isPulling={isPulling} />
            ) : null}
            <div className="flex items-center justify-center gap-2">
              <PublicPart path="settings.providers.ollama.pull.open" value={{ label: "Add a custom model", empty: false }}>
                {({ label }) => <Button variant="link" size="sm" onClick={() => setPullDialogOpen(true)}>{label}</Button>}
              </PublicPart>
              <PublicPart path="settings.providers.ollama.sync" value={{ busy: syncing, disabled: syncDisabled }}>
                <Button
                  variant="link"
                  size="sm"
                  onClick={handleSync}
                  disabled={syncDisabled}
                  title="Add every Ollama model to OpenWork, remove deleted ones, and refresh their capabilities"
                >
                  {syncing && <Loader2 className="size-4 animate-spin" />}
                  Sync all models
                </Button>
              </PublicPart>
            </div>
          </div>
        ) : null}

        {status === "running" && models.length === 0 && !isPulling && !progress ? (
          <Empty className="flex-none p-6" variant="ghost">
            <PublicPart path="settings.providers.ollama.empty" value={{ title: "No models loaded" }}>
              {({ title }) => (
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Download />
                  </EmptyMedia>
                  <EmptyTitle>{title}</EmptyTitle>
                  <EmptyDescription>
                    Pull a model from ollama.com/library to get started.
                  </EmptyDescription>
                </EmptyHeader>
              )}
            </PublicPart>
            <EmptyContent>
              <PublicPart path="settings.providers.ollama.pull.open" value={{ label: "Pull a model", empty: true }}>
                {({ label }) => <Button onClick={() => setPullDialogOpen(true)}>{label}</Button>}
              </PublicPart>
            </EmptyContent>
          </Empty>
        ) : status === "running" && models.length === 0 && progress ? (
          <PullProgressRow progress={progress} isPulling={isPulling} />
        ) : null}

        <PullModelDialog
          open={pullDialogOpen}
          onOpenChange={setPullDialogOpen}
          model={customModel}
          onModelChange={setCustomModel}
          onPull={() => void handlePull()}
        />

        {props.status ? (
          <PublicPart path="settings.providers.ollama.receipt" value={{}}>
            <Alert>
              <CheckCircle2 />
              <AlertDescription>{props.status}</AlertDescription>
            </Alert>
          </PublicPart>
        ) : null}
      </CardContent>
      <CardFooter className="border-t border-border">
        <PublicPart path="settings.providers.ollama.defaultModel" value={{ checked: setDefault }}>
          <FieldGroup className="gap-3">
            <Field orientation="horizontal">
              <Checkbox
                id="ollama-set-default"
                name="ollama-set-default"
                checked={setDefault}
                onCheckedChange={setSetDefault}
                nativeButton
                render={<button type="button" />}
              />
              <FieldLabel htmlFor="ollama-set-default">Use as default model in workspace</FieldLabel>
            </Field>
          </FieldGroup>
        </PublicPart>
        <PublicPart path="settings.providers.ollama.install" value={{ busy: installing, disabled: installDisabled }}>
          <Button onClick={handleInstall} disabled={installDisabled}>
            {installing && <Loader2 className="size-4 animate-spin" />}
            Add to workspace
          </Button>
        </PublicPart>
      </CardFooter>
    </Card>
  );
}

interface ModelListProps {
  value: string;
  onValueChange: (value: string) => void;
  children: React.ReactNode;
}

export function ModelList({ value, onValueChange, children }: ModelListProps) {
  return (
    <PublicPart path="settings.providers.ollama.models.selection" value={{ selected: Boolean(value) }}>
      <RadioGroup className="w-full gap-2" value={value} onValueChange={onValueChange}>
        {children}
      </RadioGroup>
    </PublicPart>
  )
}

interface ModelListItemProps {
  model: OllamaModel;
  selected: boolean;
}

function ModelListItem({ model, selected }: ModelListItemProps) {
  return (
    <PublicPart path="settings.providers.ollama.models.item" value={{ selected }}>
      <FieldLabel htmlFor={model.name}>
        <Field orientation="horizontal" size="sm">
          <RadioGroupItem value={model.name} id={model.name} />
          <FieldContent className="flex-row justify-between w-full">
            <FieldTitle>{model.name}</FieldTitle>
            <FieldDescription>{formatFileSize(model.size)}</FieldDescription>
          </FieldContent>
        </Field>
      </FieldLabel>
    </PublicPart>
  )
}

type PullProgressRowProps = {
  progress: PullProgressState;
  isPulling: boolean;
};

function PullProgressRow({ progress, isPulling }: PullProgressRowProps) {
  const progressLabel = progress.total && progress.completed != null
    ? `${progress.status} (${Math.round((progress.completed / progress.total) * 100)}%)`
    : progress.status;

  return (
    <PublicPart path="settings.providers.ollama.pull.progress" value={{ busy: isPulling }}>
      <FieldLabel>
        <Field orientation="horizontal" size="sm">
          <div className="relative flex aspect-square size-4 shrink-0 items-center justify-center">
            {isPulling ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
            ) : null}
          </div>
          <FieldContent className="flex-row justify-between w-full">
            <FieldTitle>{progress.modelName}</FieldTitle>
            <FieldDescription>{progressLabel}</FieldDescription>
          </FieldContent>
        </Field>
      </FieldLabel>
    </PublicPart>
  );
}

type PullModelDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model: string;
  onModelChange: (model: string) => void;
  onPull: () => void;
};

function PullModelDialog(props: PullModelDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="w-full max-w-md sm:max-w-md">
        <DialogHeader>
          <PublicPart path="settings.providers.ollama.pull.heading" value={{ title: "Pull model" }}>
            {({ title }) => <DialogTitle>{title}</DialogTitle>}
          </PublicPart>
          <DialogDescription>
            Download a model from ollama.com/library to your local Ollama instance.
          </DialogDescription>
        </DialogHeader>
        <FieldSet className="w-full">
          <FieldGroup>
            <PublicPart path="settings.providers.ollama.pull.input" value={{ label: "Model to pull", placeholder: OLLAMA_PROVIDER_CONFIG.defaultModelId }}>
              {({ label, placeholder }) => (
                <Field>
                  <FieldLabel htmlFor="ollama-model-pull">{label}</FieldLabel>
                  <Input
                    id="ollama-model-pull"
                    type="text"
                    value={props.model}
                    onChange={(event) => props.onModelChange(event.currentTarget.value)}
                    placeholder={placeholder}
                  />
                  <FieldDescription>
                    Enter a model name from ollama.com/library
                  </FieldDescription>
                </Field>
              )}
            </PublicPart>
          </FieldGroup>
        </FieldSet>
        <DialogFooter>
          <PublicPart path="settings.providers.ollama.pull.cancel" value={{ label: "Cancel" }}>
            {({ label }) => <DialogClose render={<Button variant="outline" />}>{label}</DialogClose>}
          </PublicPart>
          <PublicPart path="settings.providers.ollama.pull.confirm" value={{ disabled: !props.model.trim() }}>
            <Button onClick={props.onPull} disabled={!props.model.trim()}>
              <Download className="size-4" />
              Pull {props.model.trim() || "model"}
            </Button>
          </PublicPart>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
