import { useRef, type FormEvent, type KeyboardEvent } from "react";

export function useHostSubmit() {
  const button = useRef<HTMLButtonElement>(null);
  function accepts(event: FormEvent) {
    const native = event.nativeEvent;
    return !("submitter" in native) || !native.submitter || native.submitter === button.current;
  }
  function enter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    const form = event.currentTarget.form;
    const target = button.current;
    if (!form || !target || target.form !== form) return;
    const first = form.querySelector('button:not([type]),button[type="submit"],input[type="submit"],input[type="image"]');
    if (first === target) return;
    event.preventDefault();
    if (!target.disabled && !event.repeat) form.requestSubmit(target);
  }
  return { button, accepts, enter };
}
