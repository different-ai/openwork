# Admin computer setup

`adminComputerSetup` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`.

Without it, a member's cloud computer is created the first time that member opens OpenWork Web or sends work to the cloud. With it, an admin can create those computers ahead of time so the team is ready on day one.

## What it does

`POST /v1/org/computers` takes up to 8 member ids and answers one line per member:

| Result | Meaning |
|---|---|
| `created` | The member had no cloud computer. One is being set up now. |
| `exists` | The member already has their cloud computer. Nothing changed. |
| `skipped` | The member does not have OpenWork Web, so they cannot have a cloud computer. |
| `not_joined` | The person was invited and has not accepted yet. Run it again once they have joined. |
| `not_found` | No current member of this organization has that id. |

Running it twice is safe: the second run answers `exists`.

From the terminal:

```sh
openwork computers create --members dana@acme.test,sam@acme.test
openwork computers create --everyone
```

`--everyone` reads the member list and sends it in batches of 8, one after another.

## Rules

- The caller needs the **Set up cloud computers** permission (`computers.create`), which admins have by default.
- It never turns OpenWork Web on for anyone. That is a billing change and stays with **Manage billing**. Members without it are reported as `skipped`.
- A member still has exactly one cloud computer. The computer belongs to the member, exactly as if they had started it themselves.
- Members are looked up inside the caller's organization only. An id from another organization answers `not_found`.
- Agents are not members here: an agent's id answers `not_found`.
- The organization needs OpenWork Web (403 otherwise) and the deployment needs a cloud runtime (404 otherwise).
- Each call is recorded in the audit log as `computer.setup`, with the members it touched.

## Not included

- Choosing CPU or memory. Every cloud computer is the deployment's one size. The cloud runtime starts computers from a prepared snapshot that fixes their size, so per-computer sizes need one snapshot per size first.
- Pausing or deleting a member's cloud computer. Stopping one is its own feature, `adminComputerStop`.
- A Den page. This ships as the API and the CLI command.
