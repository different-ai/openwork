# Free models without a key

`keylessModels` · cloud and self-hosted · owner: PaulJacome · off by default

Turn this on and OpenWork Desktop offers five more free models that need no account and no key. They are listed with GPT-6 Luna under **Free, no key needed**. Luna stays the default.

![The free models together in the model picker](keyless-models.png)

They come from Kilo's gateway (`api.kilo.ai`), through its anonymous access. The list is fixed in `apps/server/src/keyless-models.ts`. A model that Kilo removes, or starts to charge for, disappears by itself.

## When a free model runs out

The chat stops and asks which model should continue. It suggests the best one left, and people can pick any other, including their own. Nothing is sent until they accept, and the new model gets the whole chat.

![The question after a free model reaches its limit](keyless-models-question.png)

The order and the scores out of 10 are the author's own comparison from December 2026, in `FREE_MODELS_BEST_FIRST`. A model with the person's own key is never replaced or suggested. Automations are not covered.

## Decide before turning it on

- **Another company gets the chats.** Kilo and the maker of the model receive what people send, and may train on it. The picker and the question both say so.
- **The limit is shared.** All five models share one allowance per internet connection, and Kilo does not publish the number. An office behind one address shares it too.
- **Where it does not appear.** Organizations that choose their own providers, and computers with `OPENWORK_DISABLE_HOSTED_MODELS`, do not get these models.

## Turning it off

While this is off, OpenWork never contacts Kilo. When it is turned off, the app tells the local server, which removes the models once no chat is running. A chat that used one keeps its history and needs another model to continue.

To try it, turn it on for everyone on a test deployment, open the model picker and choose Beam 1.0. Watch for requests to `api.kilo.ai`, and for chats that stop without asking.

`apps/server/test/keyless-models.test.ts` covers the list and the switch. `apps/app/tests/free-model-chain.test.ts` covers the order and the question.
