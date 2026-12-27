import { createExtensionBindings, type ExtensionBinding, type ExtensionBindings } from "@openwork/types/extension-points";
import {
  Component, Suspense, createContext, useContext, useMemo,
  type ComponentType, type PointerEventHandler, type ReactElement, type ReactNode,
} from "react";

export type DesktopViewInputs = {
  "composer.attach": {
    label: string;
    disabled: boolean;
    disabledReason: string | null;
    onAttach?: () => void;
    onAttachFolder?: () => void;
  };
  "composer.send": {
    mode: "send" | "stop" | "stopping" | "preparing";
    label: string;
    disabled: boolean;
    ready: boolean;
    onClick?: () => void;
    onPointerDown?: PointerEventHandler<HTMLButtonElement>;
  };
  "sidebar.newSession": {
    label: string;
    disabled: boolean;
    onCreate?: () => void;
  };
};

type ViewKey = keyof DesktopViewInputs;
export type DesktopViewProps<K extends ViewKey> = Readonly<DesktopViewInputs[K] & { Original: typeof Original }>;
export type DesktopViewBinding = {
  [K in ViewKey]: ExtensionBinding<ComponentType<DesktopViewProps<K>>> & { readonly key: K };
}[ViewKey];

const Views = createContext<ExtensionBindings<DesktopViewBinding["value"]> | null>(null);
const OriginalView = createContext<ReactNode>(null);

function Original() {
  return useContext(OriginalView);
}

export function DesktopViewProvider({ bindings, children }: {
  bindings: readonly DesktopViewBinding[];
  children: ReactNode;
}) {
  const views = useMemo(() => createExtensionBindings<DesktopViewBinding["value"]>(
    { id: "desktop.view", version: 1, kind: "view" }, bindings,
  ), [bindings]);
  return <Views.Provider value={views}>{children}</Views.Provider>;
}

function useReplacement<K extends ViewKey>(key: K): ComponentType<DesktopViewProps<K>> | undefined;
function useReplacement(key: ViewKey) {
  return useContext(Views)?.get(key);
}

type BoundaryProps = { children: ReactElement; fallback: ReactNode };
type BoundaryState = { type: ReactElement["type"]; failed: boolean };

class ViewBoundary extends Component<BoundaryProps, BoundaryState> {
  state = { type: this.props.children.type, failed: false };

  static getDerivedStateFromProps({ children }: BoundaryProps, state: BoundaryState) {
    return children.type === state.type ? null : { type: children.type, failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    const { children, fallback } = this.props;
    return this.state.failed ? fallback : <Suspense fallback={fallback}>{children}</Suspense>;
  }
}

export function DesktopView<K extends ViewKey>({ name, props, children }: {
  name: K;
  props: DesktopViewInputs[NoInfer<K>];
  children: ReactElement;
}) {
  const Replacement = useReplacement(name);
  if (!Replacement) return children;
  return (
    <OriginalView.Provider value={children}>
      <ViewBoundary fallback={children}>
        <Replacement key={name} {...props} Original={Original} />
      </ViewBoundary>
    </OriginalView.Provider>
  );
}
