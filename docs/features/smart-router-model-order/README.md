# Smart Router model order

Admins can choose which model wins a tie without removing models or retyping tasks.
In **AI Gateway → AI Providers**, open a Smart Router with two or more models.
Choose a position beside a model, then select **Save changes**. For a new router,
choose the order before selecting **Continue**.

![Smart Router editor with the summaries model in first place](./model-order.png)

Each model keeps its provider and tasks. The highest scoring model still wins.
When scores tie, the first eligible model among the tied models wins. The first
eligible model is also the fallback when routing is unavailable.

## Rollout

| Setting | Value |
| --- | --- |
| Feature | `smartRouterModelOrder` |
| Deployments | Cloud and self-hosted |
| Default | Off |
| Owner | @reachjalil |

Turning the feature off hides the position controls. Existing routers retain
their saved order. To undo a saved change, restore the previous order and save
before turning the feature off.
