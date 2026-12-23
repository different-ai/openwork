# Organization settings navigation

- **Feature key:** `orgSettingsNavigation`
- **Deployments:** Included on Cloud, opt-in on self-hosted deployments
- **Author:** `benjaminshafii`

## What changes

Den reorders the organization Settings sidebar and adds jump links to **Settings › General**. The links use native page anchors and point only to sections the person can already see. This changes navigation only: existing permissions, plan requirements, and policies still apply.

![Den Settings sidebar and the General page's section links](./settings.png)

With the Computers inventory enabled, people who can open both pages find remote access and sandbox hosting under **Computers → Computer settings**. General no longer loads either panel for them. Users who cannot open Computers retain the previous location. The sandbox panel still requires `sandboxLink`.

![Computer settings link on the inventory](./inventory.png)

Search for "remote access" or "sandboxes" to open the corresponding controls. Existing General bookmarks for `#computers` and `#sandboxes` forward to the new location. A stalled computer rule read offers a retry after 15 seconds; saving is unchanged.

![Remote access and sandbox settings on the Computer settings page](./sandboxes.png)

Diagnostics goes directly from Desktop app to Connectors. Provider checks remain in the copied report. Provider alerts link to provider settings rather than an inventory row.

![Diagnostics without the AI providers list](./diagnostics.png)

## Verify the rollout

On self-hosted deployments, enable `orgSettingsNavigation` for a test organization in platform admin. Open **Settings › General**, follow a section link, and confirm the browser scrolls to the matching heading and updates the URL fragment. Check that a member with more limited access sees no links to hidden sections and that the reordered sidebar still leads to the same settings pages.

Turning the flag off restores the previous sidebar order and removes the jump links. There is no settings data or policy change to undo.
