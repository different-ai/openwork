# Task outcome feedback

**Flag:** `taskOutcomeFeedback` · **Deployments:** `cloud`, `self_hosted` · **Default:** off · **Owner:** `benjaminshafii`

With the flag on and analytics consent granted, users can optionally answer Yes or No on eligible live, completed assistant text replies. Turning the flag off or using the kill switch removes the control without changing replies or interrupting tasks.

![Yes/No feedback on a completed reply](./task-outcome-feedback.png)

## Feedback event

`task_outcome_offered` records the first time the feedback controls mount for a completed turn. It measures availability, not whether someone noticed the controls. `task_outcome_feedback` carries `{ turn_id, outcome }`, where `outcome` is `yes` or `no`. Neither event includes prompt or reply text.

Use the latest rating per rated turn. An unrated turn is unknown, not a No. Report the Yes share among rated turns alongside rating coverage (distinct rated turns / distinct offered turns). People who choose to rate may differ from those who don't, so the Yes share is not an overall task success rate.

## Independent reliability instrumentation

These changes are not gated by `taskOutcomeFeedback`; analytics consent still applies.

| Event or field | Meaning |
| --- | --- |
| `onboarding_composer_submitted` | Onboarding composer submission; not proof that a reply arrived. |
| `onboarding_reply_received` | Legacy output signal retained for continuity. Use `onboarding_first_text_received` to measure first visible assistant text. |
| `onboarding_first_text_received` | First visible assistant text for the submitted turn. Match to the submission using both `turn_id` and `attempt_id` when available on both events; fall back to `turn_id` if `attempt_id` is absent, not if the IDs disagree. |
| `first_submit_recovery` (`outcome: accepted`) | A previously blocked first submission recovered to acceptance. This does not mean the user saw a reply. |
| `first_submit_reply_recovered` | The recovered submission produced visible assistant text. |
| `block_detail` | Refines the reported block reason when the cause is known. Leave unclassified errors unknown rather than assigning a cause without evidence. |

## Validate

1. Enable the flag for a test organization and grant analytics consent. Complete a live text reply, then verify that Yes and No emit the expected event on the same `turn_id` and that only the latest choice counts in reporting. Verify that skipping produces no rating.
2. Verify the control is absent for ineligible replies, with consent off, and with the flag off or killed. Existing replies should remain readable.
3. With analytics consent on and the feedback flag off, submit an onboarding prompt and check that the legacy output and first-text events are emitted and the first-text event joins to the correct submission. Recover a blocked first submit and check that acceptance does not count as reply recovery until visible text arrives. Check that known blocks have useful detail and unclassified errors stay unknown.
