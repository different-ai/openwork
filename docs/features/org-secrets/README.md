# Organization secrets (`orgSecrets`)

- **Feature key:** `orgSecrets`
- **Deployments:** `cloud`, `self_hosted`
- **Default:** `false`
- **Author:** `benjaminshafii`

## What it does

An admin stores a password or token once, says what it is for, and chooses who
can use it. Those people use it; nobody can read it back, including the admin.

Two kinds are offered in **Organization › Secrets** and are the focus of the
CLI:

| Kind | What it is for | How it is used today |
| --- | --- | --- |
| **A command** (`cli_env`) | A value one program reads from an environment variable, such as `PGPASSWORD` for `psql`. | A person runs `openwork secrets run <name> -- <program> …` in their terminal. Works. |
| **A website login** (`web_login`) | A username and password for one website. | Stored, shared and listed. **Not usable yet:** nothing fills it into a page. See [Not built](#not-built). |

![Adding a secret for a command, with the person chosen in the form](./secrets-add-command.png)

## The model in four questions

1. **What is it for?** A secret is locked to one program name (`psql`) or one
   exact website host (`www.example.com`). It is never given to another
   program or filled on another site. Shells, interpreters and tools like
   `curl` cannot be the program; wildcards, IP addresses and local hosts cannot
   be the site.
2. **Who can use it?** Everyone, or the teams, people and agents the admin
   chooses. A team follows its live membership. Nobody means nobody, admins
   included.
3. **Is the person asked first?** With nothing set, each person is asked and
   can choose Always for themselves. An admin can set Ask every time (nobody
   can choose Always), Use without asking, or Block, for everyone, a team, a
   person or an agent. A block wins, then Ask, then Allow.
4. **What happened?** Every release and every refusal is recorded: who, with
   which agent, from which app, for which program or site, and how it ended.

## For an admin

```sh
openwork secrets add prod-db --command psql --env-var PGPASSWORD --file ./pw.txt --members sam@example.com
openwork secrets add crm-login --site crm.example.com --username marketing@example.com --file ./pw.txt --teams Marketing
openwork secrets list
openwork secrets show prod-db
openwork secrets allow prod-db --teams Data
openwork secrets revoke prod-db --members sam@example.com --force
openwork secrets rules prod-db --rule ask --everyone
openwork secrets activity prod-db
openwork secrets activity --members sam@example.com
```

`list` shows what each secret is for, where it is used, who can use it and when
it was last used. `show` adds the approval rules and the last five uses.
`activity` is the full record. The same is in Den Web:

![The list of secrets with who can use each and when it was last used](./org-secrets-list.png)

![A secret's access, rules and activity](./secrets-detail-rules.png)

Storing, sharing and setting rules need **Manage connections**
(`connections.manage`) and a recent sign-in. Reading the list and the activity
needs **View all connections** (`connections.view`).

## For a person a secret is shared with

```sh
openwork secrets mine
openwork secrets run prod-db -- psql -h db.example.com -c "select 1"
openwork secrets my-rule prod-db --rule always
openwork secrets my-rule prod-db --rule never
openwork secrets my-rule prod-db --reset
openwork secrets activity --mine
```

`mine` lists only what is shared with the caller, never who else has it.
`run` asks at the terminal when the rule is Ask, starts the program with the
value in its environment, and shows what the program prints with the value
replaced by `[secret]` (as it is, URL-encoded, JSON-escaped, base64 and hex).
The program's exit code is the command's exit code.

A real run of all of this, against a real API and a real program, is in
[cli-transcript.txt](./cli-transcript.txt).

## What protects the value

- **It is never shown.** No route returns a saved value to a browser, and the
  CLI never prints it. Lists and details select no ciphertext.
- **It is released only to a person's own sign-in.** `POST
  /v1/org/my-secrets/:secretId/use` refuses API keys and agent sessions
  (`person_session_required`), is not exposed to agents through capability
  search (`x-mcp: false`), and checks the program or site, the access and the
  rule on every call.
- **An agent's shell cannot answer Ask.** With no one at the terminal, `run`
  is refused with `approval_required`, and the refusal is recorded.
- **It is safe at rest.** Each version has its own key and is encrypted with
  AES-256-GCM, bound to the organization, the secret, its kind, its program or
  site (and username) and where it may be used, so a row edited in the
  database fails to decrypt. With `DEN_SECRETS_BROKER_PUBLIC_KEY` set, den-api
  can store but not decrypt without `DEN_SECRETS_BROKER_PRIVATE_KEY`.

## Limits to know before using it

- **The value reaches the person's computer.** A command reads its environment
  on the machine it runs on, so a secret for a command is sent to the OpenWork
  CLI there. A person it is shared with, or a program running as them that
  takes their saved sign-in, can obtain it with effort. Share a secret only
  with people who may hold it. A cloud-only secret of these kinds is accepted
  by the API but cannot be used anywhere yet.
- **The program is matched by name.** `psql` means any program named `psql` on
  that computer, and the program can do what it likes with the value.
- **Choosing Always needs a recent sign-in, not a second person.** An agent
  running as the person within that window could choose it.
- **Output is replaced in the known spellings only.** A program that prints
  the value transformed another way is not caught.

## Not built

- **Filling a website login.** No app fills `web_login` secrets yet, and the
  form says so:

  ![Adding a website login, with the notice that it cannot be filled yet](./secrets-add-login.png)

  The
  release route for it exists and is tested (it only releases for a page on the
  locked https host), and the next step is the OpenWork desktop browser asking
  the person on its approval card and filling the page.
- **An approval card in OpenWork desktop for commands**, so an agent can ask to
  use a command secret and the person answers Once, Always or No in the app.
- **Running in OpenWork Cloud.** Cloud agents and Workbot cannot use either
  kind; there is no runner that holds the value away from the agent.

## Other kinds

Three earlier kinds stay in the API and CLI (`--type`), and are no longer
offered in the Den Web form: `mcp_header` (added to one connector's calls when
the rule is Allow), `http_header` (`POST /v1/org/secrets/:secretId/http-request`)
and `ssh_key` (`POST /v1/org/secrets/:secretId/sign-ssh`). No app calls the
last two on its own.

## Turn it on / turn it off

Toggle `orgSecrets` per organization or globally in `/admin › Features`. While
it is off, every `/v1/org/secrets*`, `/v1/org/my-secrets*` and
`/v1/org/secret-activity` route answers `404 feature_disabled`, connector calls
skip secret lookup, and **Organization › Secrets** is hidden in Den Web.

## Where the code is

- Schema: `ee/packages/den-db/src/schema/org-secrets.ts` (`org_secret`,
  `org_secret_grant`, `org_secret_rule`, `org_secret_use`).
- API: `ee/apps/den-api/src/secrets/` and
  `ee/apps/den-api/src/routes/org/{secrets,my-secrets}.ts`.
- CLI: `packages/cli/src/commands/secrets.ts`, `packages/cli/src/scrub.ts`.
- Den Web: `ee/apps/den-web/app/(den)/dashboard/_components/secrets/`.
- Tests: `ee/apps/den-api/test/api/org-secrets.api.test.ts`,
  `ee/apps/den-api/test/api/org-secret-use.api.test.ts`,
  `packages/cli/test/secrets.test.ts`.
