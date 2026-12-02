# Admin computer stop

`adminComputerStop` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`.

Without it, a member's cloud computer stops only by itself, after it has been idle for a while. With it, an admin can stop a running cloud computer right away, for example to stop paying for one nobody should be using.

## What it does

`POST /v1/org/computers/instances/:instanceId/stop` stops one cloud computer in the caller's organization.

| Answer | Meaning |
|---|---|
| 200 `stopped` | The computer was running. Its files were saved and it is stopped now. |
| 200 `already_stopped` | The computer was already stopped. Nothing changed. |
| 409 `computer_starting` | The computer is still being set up, starting or stopping. Try again in a moment. |
| 409 `computer_busy` | The computer is in the middle of work. Nothing changed. |
| 409 `computer_not_running` | The computer failed to start, so there is nothing to stop. |
| 404 `not_found` | No cloud computer in this organization has that id. |
| 404 `cloud_not_found` | This deployment has no cloud runtime. |
| 502 `stop_failed` | The provider did not confirm the stop. The computer is left running. |

A stopped computer is not deleted. It starts again by itself the next time its owner opens it or work is sent to it, exactly as after an idle stop. There is no start command because none is needed.

The stop uses the same path as the idle stop: the computer is reserved, its files are saved, then the provider is asked to stop it. If the provider does not confirm, the computer is marked running again.

From the terminal:

```sh
openwork computers stop sam@acme.test
openwork computers stop worker_123 --force
openwork computers stop sam@acme.test --dry-run
```

The command takes the computer's id, its name, or its owner's email. Members' cloud computers all carry the same name, so the email is usually the one to use. It asks before stopping unless `--force` is passed, and a computer that is already stopped needs no confirmation. `openwork computers list` shows the `stopped` status afterwards.

## Who can use it

- The caller needs the **Disconnect team computers** permission (`computers.disconnect`), which admins have by default, and a recent sign-in.
- Computers are looked up inside the caller's organization only. An id from another organization answers `not_found` and nothing changes.
- Desktops are not cloud computers: a desktop's id answers `not_found`. Use `computers disconnect` for those.
- Each stop is recorded in the audit log as `computer.stop`, with the computer and its owner.

## Turn it on

Turn on `adminComputerStop` for the organization in the feature settings. While it is off the route answers 404 `feature_disabled` and nothing else changes.

## Not built

- Stopping a computer that is in the middle of work. A busy computer is refused; there is no option to interrupt it.
- Starting a computer on request, keeping one stopped, or deleting one.
- Stopping several computers in one call.
- A Den page. This ships as the API and the CLI command.

## How it was verified

- `ee/apps/den-api/test/api/admin-computer-stop.api.test.ts` covers the flag being off, the wrong role, another organization's computer, the stop itself, a second stop, a computer still starting, a busy computer, a provider that fails, and a stopped computer waking again.
- `packages/cli/test/agents.test.ts` covers `computers stop`: confirmation, `--dry-run`, lookup by id and by owner email, and the refusals.
- The stop ran against a stand-in cloud runtime in these tests. It has not been run against a real provider.
