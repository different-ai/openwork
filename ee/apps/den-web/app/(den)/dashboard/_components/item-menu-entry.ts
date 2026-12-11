export function itemMenuEntryState({ href, disabled, disabledReason }: {
  href?: string;
  disabled?: boolean;
  disabledReason?: string;
}) {
  return disabledReason ? { href: undefined, disabled: true } : { href, disabled };
}
