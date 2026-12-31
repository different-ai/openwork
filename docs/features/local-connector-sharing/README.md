# Share local connectors

`localConnectorSharing` · Cloud and self-hosted · off by default · @benjaminshafii

Desktop only. When this is off, connectors on the computer stay there: Library lists them with no way to add them to an account or share them. Adding a new connector still works as before.

When it is on, each connector you added shows who can use it: **This computer**, **Only you** (on all your devices), a person or team, or **Everyone**. Click it to change access. To change several at once, select them and use **Change access**.

![Who can use each connector](access.png)

![Changing several at once](select.png)

- Only connectors whose address matches a published one can leave the computer. Local commands stay on **This computer** with no menu.
- OpenWork sends the published name and address. Local keys, headers and commands are never sent, and people sign in with their own account.
- Only the person who added a connector sees the menu. Connectors that use one shared key are excluded.
- **Everyone** needs an owner or admin.
- **This computer** asks first, then removes the account copy. Anyone it was shared with loses access. The local copy stays.

To try it, turn it on for one organization or member in **Admin → Features**, then reload Library. Turning it off hides the menu. Account connectors and access already granted are kept, and can still be managed in Den.
