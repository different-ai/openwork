# Smart Router model order

In **AI Gateway → AI Providers**, select **Manage** next to a Smart Router.
The best task match wins. If models tie, the eligible model higher in the
list wins. The first eligible model also handles fallback when routing is
unavailable.

## Move a model

- Drag the six-dot handle on the left. Release it at the line where you want
  to place the model.
- With a keyboard, Tab to the handle and press Space. Use the up or down
  arrow to move, then Space to drop or Escape to cancel.
- To move a model without dragging, select **Reorder**, use the up and down
  buttons, then select **Done**.

The model keeps its provider and tasks. Use **+** in the task field to
choose or create tasks. The **×** at the far right removes the model.

Select **Save changes** to keep the new order, or **Continue** when creating
a router.

![Smart Router with the summaries model first](./model-order.png)

## Rollout

| Setting | Value |
| --- | --- |
| Feature | `smartRouterModelOrder` |
| Deployments | Cloud and self-hosted |
| Default | Off |
| Owner | @reachjalil |

Turning the feature off hides the reorder controls. Existing routers keep
their saved order.
