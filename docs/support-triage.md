# Support triage

Platform admins can turn on support triage in **Admin → Support triage**. Triage starts off and requires the deployment's existing Jev configuration and a dedicated Plain API key. Create the key in the Plain workspace that receives the inbox, with access to those threads and the following permissions:

| Permission | Used for |
| --- | --- |
| `workspace:read` | Find the Plain workspace the key belongs to (also used by **Test connection**). |
| `thread:read` | List new threads and verify current thread status and priority. |
| `timeline:read` | Read the first inbound message of a thread. |
| `customer:read` | Read the sender's email domain. |
| `labelType:read`, `labelType:create` | Look up and provision the four triage label types. |
| `label:read`, `label:create` | Check a thread's labels and apply the selected label. |
| `thread:setPriority` | Change a thread's priority. |
| `thread:setStatus` | Mark a thread Done. |

**Test connection** verifies the key reaches its Plain workspace. It doesn't exercise write permissions. Then turn on triage:

| Result | Action |
| --- | --- |
| Product bug | Label Product bug and set priority to High. |
| Enterprise lead | Label Enterprise lead and set priority to Urgent. |
| Job ask or pitch | Apply the matching label and mark the thread Done. |
| Needs review or Other | Leave the thread unchanged. Filter the list to Needs review to find unclear threads. |

Den doesn't post anywhere else. To be told about bugs and leads, or to file them in a tracker, give a persistent agent a routine that reads them with `support-triage:threads` (under **OpenWork** in the agent's tools). That tool lists triaged threads newest first, filtered by category, with a link to each thread in Plain. Only platform admins, and agents they own, can use it.

Only threads created since the latest enable time are considered. Turning triage off doesn't undo changes already made in Plain. Clearing the Plain key also turns triage off. The worker doesn't send replies or mark customers as spam.

Jev receives the title, up to 4,000 characters from the first inbound message, and the sender's domain (not the email address). Den keeps the thread title, short preview, and model probabilities encrypted; it doesn't store the full message body. `support-triage:threads` returns the title, short preview, category and status, not the message body. A failed row stays visible in Den for manual review.
