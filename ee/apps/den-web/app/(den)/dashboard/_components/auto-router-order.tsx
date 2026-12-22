"use client";

import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { moveRouterModel, type RouterDraft } from "./auto-router-model";

type Lift = {
  key: string;
  from: number;
  to: number;
  label: string;
  pointer?: { id: number; startY: number; offset: number };
};

export function useRouterOrder(draft: RouterDraft, setDraft: (update: (current: RouterDraft) => RouterDraft) => void) {
  const [lift, setLift] = useState<Lift | null>(null);
  const [showButtons, setButtons] = useState(false);
  const buttons = showButtons && draft.models.length > 1;
  const [announcement, announce] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const help = useId();
  const count = draft.models.length;

  function move(key: string, label: string, to: number) {
    setDraft((current) => moveRouterModel(current, key, to));
    announce(`Moved ${label} to position ${to + 1} of ${count}.`);
  }

  function finish(commit: boolean) {
    if (!lift) return;
    if (lift.pointer && !lift.pointer.offset) {
      setLift(null);
      return;
    }
    if (commit) move(lift.key, lift.label, lift.to);
    else announce(`Cancelled. ${lift.label} is at position ${lift.from + 1} of ${count}.`);
    setLift(null);
  }

  function keyDown(event: KeyboardEvent<HTMLButtonElement>, key: string, index: number, label: string) {
    const handle = event.currentTarget;
    if (lift && ["ArrowUp", "ArrowDown", "Escape"].includes(event.key)) {
      requestAnimationFrame(() => {
        handle.focus({ preventScroll: true });
        handle.scrollIntoView({ block: "nearest" });
      });
    }
    if (event.key === "Escape" || event.key === "Tab") {
      if (lift) finish(false);
      return;
    }
    if (lift?.pointer) return;
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      if (event.repeat) return;
      if (lift) finish(true);
      else {
        setLift({ key, from: index, to: index, label });
        announce(`Picked up ${label}, position ${index + 1} of ${count}. Use the arrow keys to move, Space to drop or Escape to cancel.`);
      }
      return;
    }
    if (!lift || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const to = Math.max(0, Math.min(count - 1, lift.to + (event.key === "ArrowUp" ? -1 : 1)));
    setLift({ ...lift, to });
    announce(`${label}, position ${to + 1} of ${count}.`);
  }

  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (!lift?.pointer || event.pointerId !== lift.pointer.id || !list.current) return;
    const rows = Array.from(list.current.children);
    const offset = event.clientY - lift.pointer.startY;
    if (!lift.pointer.offset && Math.abs(offset) < 4) return;
    const to = rows.filter((element, index) => {
      const rect = element.getBoundingClientRect();
      return index !== lift.from && event.clientY > rect.top + rect.height / 2;
    }).length;
    setLift({ ...lift, to, pointer: { ...lift.pointer, offset } });
  }

  return {
    list, help, lift, buttons, announcement, keyDown, pointerMove, move, finish,
    blur(handle: HTMLButtonElement) {
      requestAnimationFrame(() => {
        if (document.activeElement !== handle) setLift((current) => current === lift ? null : current);
      });
    },
    models: lift && !lift.pointer ? moveRouterModel(draft, lift.key, lift.to).models : draft.models,
    toggle() {
      finish(false);
      setButtons(!buttons);
    },
    start(event: PointerEvent<HTMLButtonElement>, key: string, index: number, label: string) {
      if (event.button !== 0 || !event.isPrimary || lift) return;
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      setLift({ key, from: index, to: index, label, pointer: { id: event.pointerId, startY: event.clientY, offset: 0 } });
    },
  };
}

export type RouterOrder = ReturnType<typeof useRouterOrder>;

export function routerColumns(buttons: boolean) {
  return `grid items-center gap-x-2 gap-y-2 @2xl:gap-x-3 ${buttons
    ? "grid-cols-[4rem_minmax(0,1fr)_2rem] @2xl:grid-cols-[4rem_minmax(0,6fr)_minmax(0,7fr)_2rem]"
    : "grid-cols-[2rem_minmax(0,1fr)_2rem] @2xl:grid-cols-[2rem_minmax(0,6fr)_minmax(0,7fr)_2rem]"}`;
}

export function OrderedModelRow({ order, rowKey, label, index, count, disabled, children }: {
  order: RouterOrder;
  rowKey: string;
  label: string;
  index: number;
  count: number;
  disabled: boolean;
  children: ReactNode;
}) {
  const { lift, buttons } = order;
  const active = lift?.key === rowKey;
  const lifted = active && (!lift.pointer || !!lift.pointer.offset);
  const line = lift?.pointer && lift.to === index && lift.from !== index;
  const buttonClass = "flex h-9 w-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus-visible:ring-2 focus-visible:ring-gray-400 disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <li data-testid="auto-router-model-row" className="relative">
      {line ? <div aria-hidden="true" className={`absolute inset-x-0 z-20 h-0.5 rounded-full bg-gray-800 ${lift.from > index ? "-top-2" : "-bottom-2"}`} /> : null}
      <div
        className={`${routerColumns(buttons)} relative rounded-lg bg-white motion-safe:transition-shadow ${lifted ? "z-10 shadow-lg ring-1 ring-gray-200" : ""}`}
        style={lifted && lift.pointer ? { transform: `translateY(${lift.pointer.offset}px)` } : undefined}
      >
        {buttons ? (
          <div className="flex">
            {([-1, 1] as const).map((delta) => {
              const up = delta === -1;
              const Icon = up ? ChevronUp : ChevronDown;
              return (
                <button
                  key={delta}
                  type="button"
                  className={buttonClass}
                  aria-label={`Move ${label} ${up ? "up" : "down"}`}
                  data-testid={`auto-router-${up ? "up" : "down"}-${index + 1}`}
                  disabled={disabled || (up ? index === 0 : index === count - 1)}
                  onClick={() => order.move(rowKey, label, index + delta)}
                >
                  <Icon size={16} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        ) : (
          <button
            type="button"
            aria-label={`Reorder ${label}, position ${index + 1} of ${count}`}
            aria-describedby={order.help}
            aria-pressed={lifted}
            disabled={disabled || count === 1}
            data-testid={`auto-router-grip-${index + 1}`}
            className={`${buttonClass} touch-none select-none cursor-grab active:cursor-grabbing`}
            onKeyDown={(event) => order.keyDown(event, rowKey, index, label)}
            onPointerDown={(event) => order.start(event, rowKey, index, label)}
            onPointerMove={order.pointerMove}
            onPointerUp={(event) => {
              if (lift?.pointer?.id !== event.pointerId) return;
              const handle = event.currentTarget;
              order.finish(true);
              if (lift.pointer.offset) requestAnimationFrame(() => handle.focus({ preventScroll: true }));
            }}
            onLostPointerCapture={() => { if (active && lift.pointer) order.finish(false); }}
            onBlur={(event) => { if (active) order.blur(event.currentTarget); }}
          >
            <GripVertical size={18} aria-hidden="true" />
          </button>
        )}
        {children}
      </div>
    </li>
  );
}
