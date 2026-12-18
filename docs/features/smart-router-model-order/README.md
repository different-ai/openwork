# Smart Router model priorities

In **AI Gateway → AI Providers**, select **Manage** next to a Smart Router.
Edit the **Priority** beside each model. The best task match wins. If models
tie, the eligible model with the lowest number wins. This order also determines
which eligible model is first in line if routing is unavailable.

Existing routers start at **10, 20, 30** in their saved order. Give each model
a different whole number from 1 to 99,999.

- Enter **5** to move a model ahead of **10**.
- Enter **15** to insert it between **10** and **20**. Larger gaps work too,
  such as **1000**, **1001** and **2000**.
- Choose **Renumber by 10** to restore gaps while keeping the priority order.

Press **Enter** or leave the list to see the new order. Each model keeps its
provider and tasks. Select **Save changes** to keep the priorities, or
**Continue** when creating a router.

![Smart Router with three custom model priorities](./model-order.png)

## Rollout

| Setting | Value |
| --- | --- |
| Feature | `smartRouterModelOrder` |
| Deployments | Cloud and self-hosted |
| Default | Off |
| Owner | @reachjalil |

Turning the feature off hides priority fields. Existing routers retain their
saved order. To undo a saved change, restore the previous order and save
before turning the feature off.
