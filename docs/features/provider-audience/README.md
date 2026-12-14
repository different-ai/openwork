# Choose who can use an AI provider

`providerAudience` · cloud and self-hosted · @benjaminshafii · off by default

With the flag off, the picker still adds connections only on this device.

![Original device-only picker](before.png)

Turn the flag on and open Settings → AI Providers. The list separates personal connections from team providers. Only use "My entire team" for known organization-wide access; narrower or unknown grants keep their own labels. Personal connection actions, including sharing an existing key, live in the row menu. Built-in models aren't connections people added.

![Personal and team providers](settings.png)

Choose Add provider. New visits start on Just for me. Personal setup works without an OpenWork account. Signed-out people see the new flow only when the deployment rollout is on; an organization override alone applies after sign-in.

My entire team offers sign-in or account creation before any key entry. The return link only requests team setup, not a provider or a credential. After sign-in and any organization selection, the picker checks that organization's permissions. No personal key is shared automatically.

![Sign in before adding a team provider](sign-in.png)

Search covers the full catalog, not just the shortlist. Personal sign-in and API keys use the existing device flows. My entire team checks AI Gateway management access; members see who can help. Providers that need more than one key or custom settings still use advanced setup in AI Gateway.

![Personal picker](personal.png)

In chat, choose Change model → Connect more providers. The same picker opens over the draft. Signing in for team setup resumes that choice in chat. After connecting, choose a model in the picker you started from.

![Add provider from the composer](chat.png)

A manager chooses a provider, completes verification if needed, then enters a new shared key. The key goes directly to the organization's AI Gateway, not into the personal store. Confirming gives all members, including future members, access. Existing personal credentials are not copied or removed. Watch for catalog load errors, rejected writes and delayed sync.

![Team setup dialog (cropped)](team.png)

Turning off the feature restores the old settings and picker without changing saved providers or access. To revoke an existing grant, manage it in AI Gateway.
