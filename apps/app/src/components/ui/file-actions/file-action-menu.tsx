import { useQuery } from "@tanstack/react-query";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import { fileActionIntent } from "./build-file-actions";
import type { FileActionAppOption, FileActionController, FileActionDescriptor, FileActionId, FileActionTarget } from "./types";

type OpenWithCache = Map<string, { promise: Promise<readonly FileActionAppOption[]>; apps?: readonly FileActionAppOption[] }>;

function OpenWithItems({ controller, target, nativePath, menuInstanceId, cache }: {
  controller: FileActionController;
  target: FileActionTarget;
  nativePath: string;
  menuInstanceId: string;
  cache: OpenWithCache;
}) {
  const { runtimeKey, os } = controller.runtime;
  const cacheKey = JSON.stringify([runtimeKey, nativePath]);
  const { data, isPending } = useQuery({
    queryKey: ["open-with-apps", runtimeKey, nativePath, menuInstanceId],
    queryFn: () => {
      const previous = cache.get(cacheKey);
      if (previous) return previous.promise;
      const entry: { promise: Promise<readonly FileActionAppOption[]>; apps?: readonly FileActionAppOption[] } = {
        promise: controller.loadCompatibleApps(nativePath).then((apps) => apps.slice(0, 12), () => []),
      };
      cache.set(cacheKey, entry);
      void entry.promise.then((apps) => { entry.apps = apps; });
      return entry.promise;
    },
    initialData: () => cache.get(cacheKey)?.apps,
    staleTime: Infinity,
    gcTime: 0,
  });
  if (isPending || !data?.length) {
    return <DropdownMenuItem disabled>{t(isPending ? "file_actions.loading_apps" : "file_actions.no_other_apps")}</DropdownMenuItem>;
  }
  return data.map((app) => (
    <DropdownMenuItem key={app.appPath} onClick={() => void controller.execute(target, { kind: "with-app", app, nativePath })}>
      {app.icon ? <img alt="" src={app.icon} className={os === "macos" ? "size-8 shrink-0 object-contain" : "size-4 shrink-0 object-contain"} /> : null}
      <span className="truncate">{app.name}</span>
    </DropdownMenuItem>
  ));
}

export type FileActionPresentation = (id: FileActionId, label: string, native: (label: string, icon?: ReactNode) => ReactNode) => ReactNode;

export function NoFileActionIcon() {
  return null;
}

function FileActionItem({ action, controller, target, menuInstanceId, cache, menuOpen, collisionBoundary, collisionPadding, present }: {
  present?: FileActionPresentation;
  action: Extract<FileActionDescriptor, { type: "item" }>;
  controller: FileActionController;
  target: FileActionTarget;
  menuInstanceId: string;
  cache: OpenWithCache;
  menuOpen: boolean;
} & Pick<ComponentProps<typeof DropdownMenuContent>, "collisionBoundary" | "collisionPadding">) {
  const descriptionId = useId();
  const description = action.disabledReason ?? action.hint;
  const label = t(action.label);
  const native = (label: string, icon?: ReactNode) => {
    const itemProps = { disabled: Boolean(action.disabledReason), "aria-label": label, "aria-describedby": description ? descriptionId : undefined };
    const contents = (
      <>
        {icon}
        <span className="flex min-w-0 flex-col items-start">
          <span>{label}</span>
          {description ? <span id={descriptionId} className="text-xs font-normal text-muted-foreground">{t(description)}</span> : null}
        </span>
      </>
    );
    if (action.id === "open-with") {
      return (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger {...itemProps}>{contents}</DropdownMenuSubTrigger>
          {action.nativePath && !action.disabledReason ? (
            <DropdownMenuSubContent className="w-auto min-w-52 max-w-80" collisionBoundary={collisionBoundary} collisionPadding={collisionPadding}>
              {menuOpen ? <OpenWithItems controller={controller} target={target} nativePath={action.nativePath} menuInstanceId={menuInstanceId} cache={cache} /> : null}
            </DropdownMenuSubContent>
          ) : null}
        </DropdownMenuSub>
      );
    }
    const intent = fileActionIntent(action.id);
    return <DropdownMenuItem {...itemProps} onClick={() => void controller.execute(target, intent)}>{contents}</DropdownMenuItem>;
  };
  return present ? present(action.id, label, native) : native(label);
}

type FileActionMenuProps = Omit<ComponentProps<typeof DropdownMenu>, "children"> & {
  trigger?: ReactNode;
  present?: FileActionPresentation;
  actions: readonly FileActionDescriptor[];
  controller: FileActionController;
  target: FileActionTarget;
  contentProps?: Omit<ComponentProps<typeof DropdownMenuContent>, "children" | "className">;
};

export function FileActionMenu({ trigger, actions, present, controller, target, contentProps, open, defaultOpen, onOpenChange, ...rootProps }: FileActionMenuProps) {
  const id = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const isOpen = open ?? uncontrolledOpen;
  const [instance, setInstance] = useState(() => ({ open: isOpen, count: 0, cache: new Map() satisfies OpenWithCache }));
  if (instance.open !== isOpen) {
    setInstance({ open: isOpen, count: instance.count + (isOpen ? 1 : 0), cache: new Map() });
  }
  const { collisionBoundary, collisionPadding } = contentProps ?? {};
  return (
    <DropdownMenu {...rootProps} open={isOpen} onOpenChange={(next, details) => {
      onOpenChange?.(next, details);
      if (open === undefined && !details.isCanceled) setUncontrolledOpen(next);
    }}>
      {trigger ?? <DropdownMenuTrigger hidden aria-hidden="true" tabIndex={-1} />}
      <DropdownMenuContent {...contentProps} className="w-auto min-w-52 max-w-80">
        {actions.map((action) => action.type === "separator"
          ? <DropdownMenuSeparator key={action.before} />
          : <FileActionItem key={action.id} present={present} action={action} controller={controller} target={target} menuInstanceId={`${id}:${instance.count}`} cache={instance.cache} menuOpen={isOpen} collisionBoundary={collisionBoundary} collisionPadding={collisionPadding} />)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
