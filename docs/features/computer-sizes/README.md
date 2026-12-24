# Computer sizes

`computerSizes` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`.

Without it, every cloud computer is the deployment's one size. With it, an admin who sets up a member's cloud computer can choose `small`, `medium` or `large`, as long as the deployment has set that size up.

## What it does

`POST /v1/org/computers` takes an optional `size`. The computers that call creates are created on that size.

| Answer | Meaning |
|---|---|
| 200, result `created` with `size` | The computer is being created on the size asked for. `size` is `null` when none was asked for, which means the deployment's default. |
| 200, result `exists` with `size` | The member already had a computer. It keeps the size it has, which is reported. It is never resized. |
| 409 `size_unavailable` | The deployment has not set up that size. Nothing was created for anyone in the call. |
| 404 `feature_disabled` | A `size` was sent while Computer sizes is off. Nothing was created. |
| 400 | The size is not `small`, `medium` or `large`. |

`GET /v1/org/computers/sizes` lists the three sizes and, for each, whether the deployment has set it up. The CPU, memory and disk numbers are given only where the deployment states them. A size that is defined by a prepared image reports them as `null`, because the image fixes them and OpenWork does not read them back from the provider.

With the feature on, `GET /v1/org/computers` and `GET /v1/org/computers/instances/:instanceId` include each cloud computer's `size`.

A computer keeps its size for life. When it wakes after a stop, or is replaced because its image was updated, it comes back on the same size. If the deployment later removes a size, computers of that size fail to start rather than start on a different one, and are not offered an update.

From the terminal:

```sh
openwork computers sizes
openwork computers create --members sam@acme.test --size large
openwork computers create --teams Design --size small --dry-run
openwork computers list
```

`computers create --size` checks the word before sending anything. When some of the people named already have a computer of another size, the command says so and leaves those computers alone. `computers list` gains a SIZE column, where `default` means the computer was created without a size.

## Who can use it

- Choosing a size needs what setting up a computer already needs: Admin computer setup turned on, the **Set up cloud computers** permission (`computers.create`) and a recent sign-in.
- Reading the size list needs the **View team computers** permission (`computers.view`).
- Members are looked up inside the caller's organization only. Another organization's member answers `not_found` and nothing is created.
- Choosing a size never turns OpenWork Web on for anyone. A member without it is skipped as before.
- A member cannot choose or change the size of their own computer.

## Turn it on

1. Set the sizes up on the deployment. A size is available when either of these is true:
   - it has its own prepared image: `DAYTONA_SNAPSHOT_SMALL`, `DAYTONA_SNAPSHOT_MEDIUM` or `DAYTONA_SNAPSHOT_LARGE`;
   - the deployment uses no `DAYTONA_SNAPSHOT`, and the size has all three of `DAYTONA_SANDBOX_CPU_<SIZE>`, `DAYTONA_SANDBOX_MEMORY_<SIZE>` and `DAYTONA_SANDBOX_DISK_<SIZE>`.

   A deployment that starts computers from one `DAYTONA_SNAPSHOT` needs one image per size, because the image fixes the machine. CPU, memory and disk numbers alone are ignored there.
2. Turn on `computerSizes` for the organization in the feature settings.

While the feature is off, the size list answers 404 `feature_disabled`, a request that carries a `size` answers 404 `feature_disabled`, and every other answer is exactly what it was before: no `size` field appears anywhere.

## Not built

- Changing the size of a computer that exists. Delete-and-recreate is not offered either.
- Sizes other than the three, or a per-organization list of allowed sizes. Every organization with the feature on can use every size the deployment has set up.
- Limits or billing by size. A large computer counts the same as a small one.
- Choosing a size for a computer a member starts for themselves, or for an agent's computer. Those are the deployment's default.
- Helm chart values for the new variables. The feature is cloud only, so the self-hosted chart was not changed.
- A Den page. This ships as the API and the CLI commands.

## How it was verified

- `ee/apps/den-api/test/api/computer-sizes.api.test.ts` covers the flag being off (including that an unsized request answers with exactly the old fields), the wrong role, another organization's member, a size that is not set up, creating small, large and unsized computers and what the provisioner was asked for, an existing computer keeping its size, the list and detail showing the size, a stopped computer waking on its own size, a removed size failing instead of falling back, and a member without OpenWork Web being skipped.
- `ee/packages/cloud-runtime/test/provision-machine.test.ts` covers the cloud runtime creating, waking and replacing a computer on the image and resources of its size.
- `packages/cli/test/agents.test.ts` covers `computers create --size`, `computers sizes` and the SIZE column in `computers list`.
- These tests ran against a stand-in provisioner and a fake sandbox provider. No real provider was called, so the mapping from a size to a real machine has not been exercised.
