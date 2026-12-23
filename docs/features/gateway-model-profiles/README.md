# Gateway model profiles

- Feature key: `gatewayModelProfiles`
- Cloud and self-hosted, off by default
- Owner: [benjaminshafii](https://github.com/benjaminshafii)

A profile is an independently granted, named configuration of one catalog model.
Admins use [the CLI](../../../packages/cli/README.md#named-model-profiles).
The picker shows the profile name to members with a grant and usable credentials.
Selecting the ordinary model, including by raw upstream ID, does not select a profile.

## Configuration

Example fields inside a provider spec in `ai-gateway.providers`:

```json
{
  "modelProfiles": [
    {
      "id": "fast",
      "name": "Astra Fast",
      "status": "active",
      "model": "gpt-6.3-astra",
      "options": { "service_tier": "priority", "reasoning": { "effort": "high" } }
    }
  ],
  "access": [
    {
      "id": "fast-team",
      "modelProfile": "fast",
      "credentialSet": "shared",
      "audience": "team",
      "team": { "$ref": "members.teams/engineering" }
    }
  ]
}
```

Use the exported credential set and audience references for your organization.
An access entry names exactly one `modelGroup` or `modelProfile`. Profile IDs
are local to the provider spec and are remapped on import. Keep a unique name
within the provider. Existing exports without profiles still work on providers
without profiles. To remove all profiles through an import, set `modelProfiles`
to `[]` and remove their access entries. Omitting the field on a provider
that has profiles blocks the change instead of deleting them.

## Provider support and authorization

The initial adapter targets OpenAI Responses text models (GPT-5 and later).
The gateway enforces configured fields after resolving the alias. It accepts
`service_tier` (default, priority or flex), `reasoning.effort` (when supported
by the catalog), `max_output_tokens` (16 to the model limit, at most 1,000,000)
and explicitly supported `access_programs`. Other fields, headers, credentials
and alternate models are rejected. A provider may reject a tier or program
for a particular project. The gateway does not fall back to the base model.

### Restricted programs

Restricted profiles require a provider-approved project, an organization
credential set, the official OpenAI Responses endpoint and a direct grant
per member. The gateway rejects caller-supplied `access_programs`. Granting
a profile does not authorize a provider program on its own.

Gateway operators must separately configure both of the following. Neither
is portable in an organization export:

- `GATEWAY_MODEL_PROGRAM_GRANTS`: comma-separated exact scopes in the form
  `program:organizationId:credentialSetId:memberId:country:repositoryId`.
  Use the program's approved country code and the numeric GitHub repository
  ID. The gateway enforces the country restriction even if a broader scope
  appears in the list. An empty list denies all.
- `GATEWAY_MODEL_PROGRAM_PUBLIC_KEY`: the trusted ingress's Ed25519 public key
  in base64 DER SPKI. The issuer must independently verify location, member
  identity and the managed workspace's repository, strip client proofs and
  sign each request. A workspace path or caller-provided country is insufficient.
  Without this external issuer, restricted profiles cannot be used.

The ingress sends `x-openwork-model-program-proof` as base64url JSON with
`timestamp` (Unix milliseconds), `country`, `repositoryId` (decimal string)
and `signature` (base64url). Sign the UTF-8 lines below joined by LF without
a final newline. The last line is lowercase hex over the original JSON bytes,
including the selected gateway alias. Proofs are valid for at most 30 seconds
and the header is never sent upstream.

```text
openwork-model-program-v1
<exact scope from the deployment allowlist>
<timestamp>
<SHA-256 of the request body>
```

## Rollout and recovery

Apply the additive database migration first, then deploy the gateway and Den
API before enabling the organization feature. Use `models profiles create`
and `models allow --model-profile` with a test member, then compare their
inventory with another member's. Check `config pull` followed by `config diff`
for no changes. Turning the feature off hides profile aliases and blocks their
use and new grants while preserving definitions. Revoke individual grants
to remove access permanently. Remove profile grants before reverting to a
gateway version that cannot distinguish profiles from ordinary groups.
