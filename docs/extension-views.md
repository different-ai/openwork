# Replace one desktop control

Edit `apps/app/src/react-app/kernel/desktop-customizations.ts` in a trusted
build. The bindings apply to this React tree. Rebuild the app to ship them.

```ts
import { createElement } from "react";
import { Button } from "@/components/ui/button";
import type { DesktopViewBinding } from "./desktop-views";

export const desktopViews: readonly DesktopViewBinding[] = [{
  version: 1,
  key: "composer.attach",
  value: ({ disabled, onAttach }) => createElement(Button, {
    type: "button", variant: "outline", size: "sm", disabled, onClick: onAttach,
  }, "Add file"),
}];
```

This replaces the entire plus menu with a direct file picker. To keep all
the existing menu choices, render `createElement(Original)` inside your
component instead. The host also supports `composer.send` and
`sidebar.newSession`. The send control doubles as Stop during a turn.
Read `mode` before choosing its behavior.

Removing a binding restores the built-in control. An error or pending
render falls back to that control. Hiding a control does not revoke access.
Enforce restrictions on the server too.

![The default composer with a draft](evidence/extension-default.png)
![The same draft with a direct file picker](evidence/extension-custom.png)
