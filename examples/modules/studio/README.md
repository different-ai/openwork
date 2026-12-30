# Studio

A Library module with a native OpenWork composer and two server actions:

- **Polish draft** uses `composer.read` after draft review. It sends the reviewed text to one allowed Gateway model and shows the suggestion separately. It never replaces the draft or posts to chat.
- **Check workspace access** calls `users.me`, `agents.list`, and `computers.list` under the current member's access. It passes no draft, calls no model, shows only counts from the returned lists, and doesn't display names, IDs, or raw responses. It doesn't start agents or control computers.

Run `openwork models check --org my-test-org --json` as an intended user. Choose the `alias` of a usable Gateway model supporting `chat/completions` and replace the all-zero placeholder in `models[0]`. You can list several compatible aliases in preference order. At run time `tools.models.list({})` returns only listed aliases that are also in the caller's catalog. Listing does not grant access or send the draft to a model.

From the repository root, validate the manifest locally (this does not call a model):

```sh
openwork dev examples/modules/studio --once
```

In a test org with OpenWork modules enabled, install and approve Studio, then open its Library section. Type a non-sensitive draft such as `We needs to move the review to Friday.`, click **Polish draft**, and review the text before allowing the run. Confirm the suggestion appears separately and the draft remains unchanged. Then choose **Check workspace access**. Each inventory shows a count when the member can read it and `unavailable` otherwise. Personal Agents is Cloud-only; the computer count and model action work independently of it.

The two `server` entries are JavaScript function bodies: the host supplies `input` and `tools`, and each body returns display text. No SDK or provider key is needed in the module.
