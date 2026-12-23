# Automations: fewer calendar checks

- Feature: `calendarTriggerSmartChecks` (off by default)
- Deployments: cloud and self-hosted
- Owner: `reachjalil`

Before-and-after-meeting Automations read their owner's Google Calendar every
5 minutes, on every Den replica: 288 reads per person per day per replica. With
this on, Den saves the next 24 hours of meetings and works out runs from that
list. A simulated day with six meetings takes 30 reads per person.

## When Den reads

- Every 30 minutes from 07:00 to 19:00 in the Automation's time zone, and every
  4 hours outside it. With several time zones, it is day when it is day in any.
- Just before a run, unless the last read was under 5 minutes ago. A moved or
  cancelled meeting does not run at its old time.
- After a calendar Automation is created or edited, at most every 5 minutes.
- 5 minutes after a failed read. Meanwhile the saved meetings still run.

Every read covers the full 24 hours and restarts the timer. Only people with an
active calendar Automation are read.

A before-the-meeting run may start late until the meeting starts. Other runs
may start up to 10 minutes late, as before. `calendarTriggerLateFrom` holds
this rule on its own.

## What to know before turning it on

A meeting added, moved earlier or accepted in Google Calendar can go unnoticed
for up to 30 minutes in the day and 4 hours overnight. A before-the-meeting run
is then late, or missed if the meeting has started. An after-the-meeting run is
missed when it is noticed more than 10 minutes after its time.

## What is saved

One `automation_owner_calendar` row per person: encrypted facts about meetings
an Automation could run for, and when they were last read. The row lets
restarts reuse the list and lets one replica read for all. It is deleted when
the person has no active calendar Automation, loses Google access, or their
organization is deleted.

Turning the feature off returns to reads every 5 minutes and deletes the saved
lists. Runs already started are not affected, and no meeting runs twice.

## What to watch

The `automation_calendar_triggers` log component reports failed reads and
failed cycles. Run receipts show each run's scheduled and actual start.
