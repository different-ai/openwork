# Organization sandbox link (`sandboxLink`)

- **Feature key:** `sandboxLink`
- **Deployments:** cloud and self-hosted
- **Author:** `benjaminshafii`
- **Status:** off by default

Organization admins can choose where OpenWork opens supported sandboxes. Den stores one Differently address, project, template, port mode, optional contract commit and project key per organization. Den encrypts the key at rest and does not return it to the browser. Members keep opening computers from the same places. The runner chooses the provider for each kind of work.

![Where sandboxes run](sandbox-link.png)

## Try it

1. In Differently, publish a Linux desktop template such as `workbot-desktop` on a ready pool with `exec`, `files` and `ports.expose`. Create a project such as `prj_example` and issue a project key with `sandboxes:read`, `sandboxes:write` and `sandboxes:exec`.
2. As a platform admin in Den Admin (`/admin`), open the test organization. Go to **Features › Settings** and turn on **Organization sandbox link** for that organization. Leave the deployment-wide flag off while testing the override. If testing new Workbot computers, turn on `workbotDifferently` for the same organization.
3. In Den web, select that organization and open **Settings**. Find **Where sandboxes run** next to the computer rules. As an organization admin, enter the HTTPS server address, project ID, template and project key. Use `native` unless the server provides the Differently browser gateway. Set the 40-digit hexadecimal contract commit if you need to pin the server contract.
4. Select **Test connection**. Confirm the server accepts the project key, the scopes match and the template has a ready pool. Save the link and refresh. Confirm the key stays hidden and review **What runs there**. If a deployment default is shown, use **Use your own server** to set an override. If configuration files manage the link, the section is read-only and tells you where to change it.
5. Open a fresh computer from a personal agent, the Slack assistant or a cloud Automation on the runner. Confirm it runs on the selected project and template. If Workbot is enabled for Differently, repeat in a fresh Workbot conversation using **Open computer**.

The admin address must use HTTPS without credentials, a query or a fragment. Den refuses private and reserved addresses unless `DEN_ALLOW_PRIVATE_MCP_URLS` is on. Only then does Den accept HTTP on loopback.

## API routes

The admin routes use a user session and the active organization. The `sandboxLink` flag must be on. They return no key and use `Cache-Control: no-store`.

| Method and path | Permission | What it does |
| --- | --- | --- |
| `GET /v1/org/sandbox-link` | `computers.view` | Read the link status, source and support for each use. On Cloud, an inherited deployment link is not shown. |
| `PUT /v1/org/sandbox-link` | `organization.update` | Save or update the organization's link. A row managed by configuration files cannot be edited here. |
| `POST /v1/org/sandbox-link/test` | `organization.update` | Test the supplied settings without saving. Limited to 10 tests per organization per 5 minutes. |
| `DELETE /v1/org/sandbox-link` | `organization.update` | Remove an admin-managed link. The active source falls back to the deployment default or the built-in provider. |
| `GET /v1/headless/sandbox-link/:organizationId?use=<use>` | Runner callback token | Get the decision for `workbot_computer` or `agent_computer`, including the key if a link resolves. Not a browser route. |

For save or test, omit the key only when the normalized address matches the saved organization link. Otherwise, supply the project key for that address. The CLI uses `openwork sandbox-link show`, `set`, `test` and `remove` for the same organization setting.

## Uses and limits

| Use | What runs | Where it runs today |
| --- | --- | --- |
| `workbot_computer` | Computers opened from Workbot conversations | Differently when a link applies and `workbotDifferently` is on. |
| `agent_computer` | Personal agent, Slack assistant and cloud Automation computers on the headless runner | Differently when a link applies and `sandboxLink` is on. |
| `cloud_computer` | Den cloud computers and OpenWork Web workers, personal and shared | Built-in provider. The Differently adapter lacks persistent workspace and data mounts (`volumes`), detached bootstrap (`detached_exec`), and configured auto-pause and archive (`lifecycle_auto_pause`). |
| `registered_tool` | Tool calls on an already registered cloud computer | The cloud computer's own provider and reference. Differently needs cloud computer support (`cloud_computer`) and a Differently executor (`differently_executor`). |

## How Den chooses a provider

1. An unsupported use stays on the built-in provider. The decision names the missing capabilities.
2. For Workbot computers only, the runner's legacy `HEADLESS_DIFFERENTLY_*` settings win for the one organization they name.
3. The organization's own link wins next. An admin can set it through Den web, the API or CLI. Configuration files set the same link through `settings.sandbox-link` and make it read-only in Den.
4. The Den API deployment default applies if the organization has no link. See [Set a deployment default](../../../packages/docs/self-host/sandbox-link.mdx#set-a-deployment-default) for the environment and Helm values.
5. If nothing is configured, OpenWork uses the built-in provider.

The flag for each use controls whether it can open new sandboxes there. Turning the flag off does not change the recorded provider for a computer that already opened.

## Turn it off

Turning off `sandboxLink` hides **Where sandboxes run** and `settings.sandbox-link`. The admin routes answer `404 feature_disabled`. Den keeps the saved link. Personal agents, the Slack assistant and Automations do not open new sandboxes on it. Already opened sandboxes can still be reopened and removed. Workbot computers follow `workbotDifferently` instead. See [Differently computers in Workbot](../workbot-differently/README.md).

## What to watch

- Test with a fresh conversation or task to check new placement. Reopen an existing one to check that it keeps its original sandbox after a runner restart or when its flag is turned off.
- Check a second organization to confirm it still uses its own link, the deployment default or the built-in provider as expected. Check cloud computers and registered tools separately. They must not move to Differently.
- Check project identity, key scopes, template and pool health when a test fails. Keep keys and browser grants out of logs and evidence.
- Keep the original link configured until its bound sandboxes are removed. A bound computer whose link no longer resolves shows an error. It does not silently move to another provider.
- Agent, Slack assistant and Automation computers on a Differently server are covered by tests with fakes. Verify them on a live server before turning the flag on for more organizations.
