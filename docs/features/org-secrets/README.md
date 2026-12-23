# Organization secrets (`orgSecrets`)

- **Feature key:** `orgSecrets`
- **Deployments:** `cloud`, `self_hosted`
- **Default:** `false`
- **Author:** `benjaminshafii`

## What it does

An admin stores an API key or a website login once, says what it is for, and
chooses who can use it. Those people use it; nobody can read it back, including
the admin.

| What you store | How it is used | Can the person extract it? | Status |
| --- | --- | --- | --- |
| **An API key, in requests to a service** | OpenWork Cloud adds the key to requests for one host and removes it from the answer. | No. The key never reaches a person, an agent or a computer. | Works: `openwork secrets request` |
| **A program's key, on their computer** | OpenWork gives the key to one program, in an environment variable. | Yes, with effort. It is on their computer while the program runs. | Works: `openwork secrets run` |
| **A website login** | An agent's cloud browser fills it on one website. | No. The password reaches only that browser's own process, encrypted on the way. | Works in Workbot and agents' cloud browsers; see [Website logins](#website-logins). Not in the desktop app yet. |

![Adding an API key that stays in OpenWork Cloud](./secrets-add-api-key.png)

## The model in four questions

1. **What is it for?** A secret is tied to one exact service host
   (`api.example.com`), one program name (`psql`) or one exact website host
   (`www.example.com`). It is never sent, given or filled anywhere else.
   Wildcards, IP addresses and local hosts cannot be the host; shells,
   interpreters and tools like `curl` cannot be the program.
2. **Who can use it?** Everyone, or the teams, people and agents the admin
   chooses. A team follows its live membership. Nobody means nobody, admins
   included. A secret given to an agent is used by that agent on its own,
   for anyone who can use the agent. Sharing a secret with everyone does not
   give it to agents.
3. **Is the person asked first?** With no rule, each person is asked and can
   choose Always for themselves. An admin can set Allow, Ask or Block for
   everyone, a team, a person or an agent. A block wins, then Ask, then Allow.
   Only a person at a terminal can answer Ask: an agent's shell or an API key
   cannot.
4. **What happened?** Every use and every refusal is recorded: who, with which
   agent, from which app, for which request, program or site, and how it ended.

## Give an agent a secret, in three commands

```sh
openwork secrets set billing-api --api api.example.com
openwork agents secrets add "Sales coach" billing-api
openwork secrets activity billing-api
```

`set` asks for the value at a hidden prompt, or takes it from a pipe or
`--file`. It is never passed on the command line and never shown again.
`agents secrets add` lets that agent use it on its own; the agent names the
secret and never gets the value. Anyone who can use the agent can have it use
the secret, without having the secret themselves. `activity` shows what it
did.

## For an admin

```sh
openwork secrets set billing-api --api api.example.com --header X-API-Key
openwork secrets set crm-login --login crm.example.com --username marketing@example.com
openwork secrets set prod-db --program psql --env PGPASSWORD --members sam@example.com
pbpaste | openwork secrets set billing-api
openwork secrets list
openwork secrets show billing-api
openwork secrets allow billing-api --teams Data
openwork secrets revoke billing-api --members sam@example.com --force
openwork secrets rules billing-api --rule ask --everyone
openwork agents secrets list "Sales coach"
openwork agents secrets remove "Sales coach" billing-api
openwork secrets activity billing-api
openwork secrets activity --members sam@example.com
```

`set` with only a name replaces the value of a secret that exists. What a
secret is for never changes; remove it and store it again instead.

`list` shows what each secret is for, where it is used, who can use it and when
it was last used. `show` adds the approval rules and the last five uses.
`activity` is the full record. The same is in Den Web:

![An API key's access, rules and activity](./secrets-api-key-detail.png)

Storing, sharing and setting rules need **Manage connections**
(`connections.manage`) and a recent sign-in. Reading the list and the activity
needs **View all connections** (`connections.view`).

## For a person a secret is shared with

```sh
openwork secrets mine
openwork secrets request billing-api GET https://api.example.com/v1/invoices
openwork secrets request billing-api POST https://api.example.com/v1/invoices --data '{"customer":"acme"}'
openwork secrets run prod-db -- psql -h db.example.com -c "select 1"
openwork secrets my-rule billing-api --rule always
openwork secrets activity --mine
```

- `mine` lists only what is shared with the caller, never who else has it.
- `request` sends one https request through OpenWork Cloud, which adds the key.
  The answer is shown with the key replaced by `[secret]`. The key itself is
  never sent to the caller.
- `run` starts the program with the value in its environment and shows what it
  prints with the value replaced.

A real run of all of this, against a real API, with only the outside service
faked, is in [cli-transcript.txt](./cli-transcript.txt).

## For an agent

An agent uses an API key that stays in OpenWork Cloud through two
capabilities in OpenWork Connect:

- `listMyOrganizationSecrets`: the secrets it may use, by name, with what
  each is for. No values.
- `sendRequestWithOrganizationSecret`: one https request to the key's host.
  OpenWork Cloud adds the key and returns the answer with the key replaced.

Which secrets it may use depends on what the agent is:

| | An agent you made (scheduled runs and its chats) | Your own assistant (the desktop agent, Workbot) |
| --- | --- | --- |
| Uses | the secrets an admin gave that agent | the secrets shared with you |
| Without anyone approving | yes, that is what `agents secrets add` means | only when you chose always, or an admin set Allow |
| Who it is | decided by the run OpenWork started, never by what the agent says | you |

- An agent you made does not need the OpenWork connector turned on to use its
  secrets, and its secrets do not turn that connector on.
- Naming an agent in a request does not borrow that agent's standing: the
  rule for an agent counts only inside that agent's own run.
- An agent cannot approve anything. Under Ask the call answers
  `approval_required` and nothing is sent.
- Storing, replacing, sharing, changing a rule and releasing a value to a
  computer are not reachable by agents at all.

Not yet for agents: keys given to a program.

## Website logins

```sh
openwork secrets set crm-login --login crm.example.com --username marketing@example.com
openwork agents secrets add "Sales coach" crm-login
```

When that agent's cloud browser is on `https://crm.example.com`, the page's
observation offers the login by name. The agent types the username and fills
the password with `fill_secret`. It never has the password.

How the password travels:

1. The runner, outside the agent's computer, sees the page address in a
   browser result and asks OpenWork Cloud which logins the caller has
   (`POST /v1/headless/site-logins/list`, names only).
2. For a login on that exact site, it asks the browser on the agent's computer
   for a public key, and asks OpenWork Cloud to release the login sealed to
   that key (`POST /v1/headless/site-logins/release`). OpenWork Cloud checks
   the same grants and rules as for an API key and records the use.
3. The runner passes the sealed blob to the browser. Only the browser's own
   process, which the agent's shell cannot read, can open it.
4. The browser enrolls it for that one conversation and that one site. When
   the agent fills it, the page gets a placeholder, and the real password is
   swapped in as the request leaves, only towards that site.

What follows from that:

- The model, the page's scripts, the runner, its logs and the command line on
  the agent's computer never hold the password. The command line is why it is
  sealed: it is the only way to reach that browser.
- The MCP token of the turn says who is asking. An agent's own run uses the
  logins given to that agent; a person's own Workbot uses the logins shared
  with that person, and only when the rule is always or Allow. There is no
  approval card in cloud yet, so under Ask the agent is told the login is
  waiting for the person.
- The browser forgets a login about 90 seconds after the runner last used the
  computer, and gets it again the next time the agent is on that site. Each
  time is one line in the activity.
- Taking a login away or replacing its password reaches a running browser
  within about a minute of its next use.
- A read-only turn gets no logins.

[`site-login-transcript.txt`](./site-login-transcript.txt) is this flow run
with the real CLI, a real den-api, the real runner relay and a real Chromium
against a local test site: the site receives the password, and nothing the
model saw, nothing sent to the computer and no file on it contains it.

Proven with those real parts joined in one process. Not yet run: a deployed
runner with a provider's computer, and a real model choosing the actions.

## What protects the value

- **It is never shown.** No route returns a saved value to a browser, and the
  CLI never prints it. Lists and details select no ciphertext.
- **An API key added to requests never leaves OpenWork Cloud.** `POST
  /v1/org/secrets/:secretId/http-request` sends the request from den-api, only
  to the key's host, without following redirects, and replaces the key in the
  response body and headers. An approval is accepted only from a person's own
  sign-in.
- **A program's key is released only to a person's own sign-in.** `POST
  /v1/org/my-secrets/:secretId/use` refuses API keys and agent sessions and
  checks the program, the access and the rule on every call.
- **Agents reach only two things:** the list of secrets shared with them, and
  sending a request with an API key. Every other secrets route is hidden from
  capability search (`x-mcp: false`, and the Secrets tag is not on the
  allowed list).
- **It is safe at rest.** Each version has its own key and is encrypted with
  AES-256-GCM, bound to the organization, the secret, its kind, its host or
  program (and username) and where it may be used, so a row edited in the
  database fails to decrypt. With `DEN_SECRETS_BROKER_PUBLIC_KEY` set, den-api
  can store but not decrypt without `DEN_SECRETS_BROKER_PRIVATE_KEY`.

## Limits to know before using it

- **A request's answer is shown to the caller.** OpenWork replaces the key
  where it appears, but whatever else the service returns is visible. A key
  that can fetch other secrets, or mint tokens, hands those to the caller.
- **One request at a time.** There is no proxy yet: a program or SDK that
  makes its own requests cannot use a key that stays in OpenWork Cloud. Answers
  are cut at 64 KB and redirects are not followed.
- **A program's key reaches the person's computer.** The person, or anything
  running as them with their saved sign-in, can obtain it with effort. The
  program is matched by name, and can do what it likes with the value.
- **Choosing Always needs a recent sign-in, not a second person.**
- **Output is replaced in the known spellings only** (as it is, URL-encoded,
  JSON-escaped, base64, hex).

## Not built

- **Website logins in the desktop app and in OpenWork Web chats.** Only
  Workbot's and agents' cloud browsers fill them, and the form says so.
- **An approval card in cloud**, so a login or key under Ask can be approved
  from the chat instead of being refused.
- **Sign-in codes.** A site that asks for a code or a captcha still needs a
  person.
- **A proxy for cloud computers**, so programs and browsers on a computer the
  person controls can use an API key or a login without ever holding it.
- **An approval card in OpenWork desktop**, so an agent can ask and the person
  answers Once, Always or No in the app.

## Retired kinds

SSH keys and connector headers can no longer be stored, and the SSH signing
route and connector header injection are removed. A secret of either kind that
already exists is still listed so it can be removed; it cannot be used or
replaced.

## Turn it on / turn it off

Toggle `orgSecrets` per organization or globally in `/admin › Features`. While
it is off, every `/v1/org/secrets*`, `/v1/org/my-secrets*` and
`/v1/org/secret-activity` route answers `404 feature_disabled` and
**Organization › Secrets** is hidden in Den Web.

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
