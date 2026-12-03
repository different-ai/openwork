# Shared computer grants

`computerGrants` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`.

Without it, every cloud computer belongs to one member and only that member can use it. With it, an admin can record a named computer that belongs to the organization, and grant it to members and agents one by one.

**Members and agents cannot open a shared computer yet.** This feature ships the computer record, the grants, the check that decides who may use the computer, and the listings. Nothing in the product starts a shared computer or connects anyone to one. See [Not built](#not-built) for exactly what is missing.

## What it does

A shared computer is a cloud computer with a name and no owner. The name is lowercase letters, digits and hyphens, up to 48 characters, starts and ends with a letter or a digit, and is unique in the organization. The name `cloud` is refused because members' own computers use it.

| Route | What it does | Needs |
|---|---|---|
| `POST /v1/org/computers/shared` | Records a shared computer. Body: `name`, and `size` when Computer sizes is on. | `computers.create`, recent sign-in |
| `GET /v1/org/computers/shared` | Lists the organization's shared computers, each with how many current members and agents it is granted to. | `computers.view` |
| `GET /v1/org/computers/shared/granted` | Lists the shared computers granted to the caller: id, name and status. | Membership |
| `GET /v1/org/computers/shared/:computerId/grants` | Lists who one shared computer is granted to, who granted it and when. | `computers.view` |
| `POST /v1/org/computers/shared/:computerId/grants` | Grants the computer to one member (`memberId`) or one agent (`agentId`). | `computers.create`, recent sign-in |
| `DELETE /v1/org/computers/shared/:computerId/grants/:memberId` | Ends one grant. | `computers.create`, recent sign-in |

Every route answers 404 `feature_disabled` while the feature is off.

Creating a shared computer stores it with the status `stopped`. No machine is started and no access token is made. Asking for a name that exists answers `exists` and changes nothing, including the size.

| Answer | Meaning |
|---|---|
| 200 `created`, `exists` | The shared computer, new or already there. |
| 200 `granted`, `exists` | The grant, new or already there. |
| 200 `revoked`, `not_granted` | The grant is gone, or was not there. |
| 409 `not_shared` | The computer is a member's own. A member's own computer can never be granted. |
| 409 `member_not_joined` | The person has not accepted their invitation. |
| 409 `name_reserved` | The name is `cloud`. |
| 409 `size_unavailable` | The deployment has not set up that size. Nothing was created. |
| 404 `computer_not_found`, `member_not_found`, `agent_not_found` | Not in the caller's organization. Nothing changed. |
| 404 `cloud_not_found` | The deployment has no cloud computers. |
| 403 | The caller lacks the permission or a recent sign-in, or the organization has no OpenWork Web. |
| 400 | A bad name, or a grant that names both a member and an agent, or neither. |

### The access check

The check that decides who may use a cloud computer now has a second form: this computer, for this member. It answers yes only when all of these are true at the moment it is asked:

- Shared computer grants is on for the organization.
- The computer is in that organization, has a shared name and has no owner.
- A grant exists for that member on that computer.
- The member is a current member of that organization. For an agent, the agent is not archived.

A member the check lets in gets exactly what an owner gets on their own computer, and nothing more. Everyone else, including the organization's owner and the admin who made the grant, gets the same answer as for a computer that does not exist.

The check reads the grant each time, so a revoke takes effect on the next check. Removing a member from the organization, archiving an agent and deleting the organization delete the grants involved. Coming back does not bring a grant back. Turning the feature off ends access at once and keeps the grants, so access returns if it is turned on again.

A member's own computer is never treated as shared: a computer without a shared name is refused by the routes and by the check, even when a grant row for it exists and even when its owner's account is gone.

From the terminal:

```sh
openwork computers create --name build-box
openwork computers create --name render-box --size large
openwork computers grant build-box priya@acme.test
openwork computers grant build-box --agent "Build helper"
openwork computers grant build-box --team Data
openwork computers create --name data-box --team Data
openwork computers grants
openwork computers grants build-box
openwork computers revoke build-box priya@acme.test
openwork computers revoke build-box --team Data
```

`computers create --name` does not take `--everyone`, `--teams` or `--members`. `computers create --name <name> --team <team>` creates the computer and then grants it to that team; a team that does not exist stops the command before anything is sent. `computers revoke` asks first unless `--force` is passed, and sends nothing when the grant is not there.

A team grant covers whoever is in the team at the time of the access check. Someone who joins the team later is covered, and someone who leaves the team or the organization is not. A team grant and a member's own grant are separate: revoking one leaves the other in place. Deleting a team removes its grants.

## Who can use it

- Creating a shared computer, granting and revoking need the **Set up cloud computers** permission (`computers.create`) and a recent sign-in.
- Listing shared computers and their grants needs the **View team computers** permission (`computers.view`).
- Any member can list the shared computers granted to themselves, and sees only those.
- Creating a shared computer needs OpenWork Web for the organization and a deployment with cloud computers.
- Computers, members and agents are looked up inside the caller's organization only.
- Grants are made to one member, one agent or one team at a time. An agent is granted through its own membership, so it is checked the same way a person is.
- Agents are not offered these actions.

## Turn it on

Turn on `computerGrants` for the organization in the feature settings. A `size` on a shared computer also needs `computerSizes`.

While the feature is off, the eight routes answer 404 `feature_disabled`, the access check lets nobody in through a grant, and every other answer is what it was before.

## Not built

- **Reaching a shared computer.** No route starts one, makes its access tokens or opens a session on it. The places a member reaches a cloud computer today (opening it, remote sessions, routines, cloud coding) all look up the caller's own computer and cannot name another one. The new form of the access check has no caller in the product.
- **Keeping people apart on one computer.** A cloud computer is prepared with its owner's model credentials, connector sign-ins and files. A shared computer has no owner, and nothing yet decides whose credentials it runs with or keeps several members' work separate. This has to be designed before anyone is connected.
- **Stopping an idle shared computer.** The idle check asks whether the owner has work running. It has no answer for a computer with several users.
- **Agents in a granted team.** The team path checks that the member is current and is not the setup agent. Whether an agent that is a member of a granted team should be covered has not been decided.
- **Checking OpenWork Web for the person granted.** It is checked for the organization when the computer is created, not for each member at grant time.
- **Deleting or renaming a shared computer.**
- **A shared marker in the computer list.** In `GET /v1/org/computers` a shared computer appears under its name with no owner.
- **A Den page.** This ships as the API and the CLI commands.

## How it was verified

- `ee/apps/den-api/test/api/computer-grants.api.test.ts` covers the flag being off (every route answers 404 and nothing is stored), creating a shared computer and that no machine is started and no token is made, refused names, the size rules, an organization without OpenWork Web and a deployment without cloud computers, the wrong role, granting to a member and to an agent, a person who has not joined, another organization's computer, member and agent, a member's own computer refused by the routes and by the check even with a grant row written straight into the database, the access check letting in the granted member and agent and nobody else, a revoke taking effect on the next check, the flag being turned off, a removed member and an archived agent losing access and their grants, a deleted organization's shared computers and grants being removed, the audit records, and that agents are not offered the actions.
- `packages/cli/test/agents.test.ts` covers `computers create --name`, `computers grant`, `computers revoke` and `computers grants`.
- The access check ran only in tests, with the cloud runtime replaced by stand-ins. No shared computer has been started, on a real provider or a fake one, and no member has been connected to one.
- A request with a sign-in that is not recent was not tested for these routes; they use the same permission check as Admin computer setup.
