import { memo, useInsertionEffect, useRef, type ComponentType } from "react";
import { shallow } from "zustand/shallow";

const isHandlerName = (name: string) => /^on[A-Z]/.test(name);
const isAnyName = () => true;

function useLatest<Members extends object>(members: Members, tracks: (name: string) => boolean): Members {
  const latest = useRef(members);
  const wrappers = useRef(new Map<string, (...args: unknown[]) => unknown>());
  const previous = useRef<Members | null>(null);
  useInsertionEffect(() => { latest.current = members; });

  const next = { ...members };
  for (const [name, member] of Object.entries(members)) {
    if (typeof member !== "function" || !tracks(name)) continue;
    let wrapper = wrappers.current.get(name);
    if (!wrapper) {
      wrapper = (...args) => {
        const current: unknown = Reflect.get(latest.current, name);
        return typeof current === "function" ? Reflect.apply(current, undefined, args) : undefined;
      };
      wrappers.current.set(name, wrapper);
    }
    Reflect.set(next, name, wrapper);
  }
  if (previous.current && shallow(previous.current, next)) return previous.current;
  previous.current = next;
  return next;
}

export function useLatestFunctions<Members extends object>(members: Members): Members {
  return useLatest(members, isAnyName);
}

export function useLatestHandlers<Members extends object>(members: Members): Members {
  return useLatest(members, isHandlerName);
}

export function memoWithLatestHandlers<Props extends object>(Component: ComponentType<Props>) {
  const Memoized = memo(Component);
  return function WithLatestHandlers(props: Props) {
    return <Memoized {...useLatestHandlers(props)} />;
  };
}
