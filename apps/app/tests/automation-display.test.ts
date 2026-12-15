import { expect, test } from 'bun:test'
import { compareNextRun, shortSchedule, nextRunLabel, runPreview } from '../src/react-app/domains/automations/automation-display'
import type { AutomationSchedule } from '@openwork/types/automations'
const weekly: AutomationSchedule = { kind: 'weekly', timezone: 'America/Los_Angeles', daysOfWeek: [1,2,3,4,5], hour: 9, minute: 0 }

test('the schedule has a readable weekday label and retains time zone differences', () => {
  expect(shortSchedule(weekly, weekly.timezone)).toStartWith('Weekdays at ')
  expect(shortSchedule({...weekly,daysOfWeek:[3]},weekly.timezone)).toStartWith('Every Wednesday at ')
  expect(shortSchedule({...weekly,daysOfWeek:[0,6]},'UTC')).toContain('America/Los Angeles')
  expect(shortSchedule({...weekly,daysOfWeek:[0,1,2,3,4,5,6]})).toStartWith('Daily at ')
  expect(shortSchedule({kind:'event'})).toBe('When an event arrives')
})

test('no fictional next run for paused, archived, blocked or event tasks',()=>{
  expect(nextRunLabel({state:'needs_attention',nextDueAt:1},weekly)).toBe('Needs attention')
  expect(nextRunLabel({state:'inactive',nextDueAt:1},weekly)).toBe('Paused')
  expect(nextRunLabel({state:'archived',nextDueAt:1},weekly)).toBe('Archived')
  expect(nextRunLabel({state:'active',nextDueAt:null},{kind:'event'})).toBe('On event')
  expect(nextRunLabel({state:'active',nextDueAt:null},weekly)).toBe('Not scheduled')
})

test('blocked items come first, then the next scheduled tasks, then paused items', () => {
  const tasks = [
    { state: 'inactive', nextDueAt: null }, { state: 'active', nextDueAt: 12 },
    { state: 'active', nextDueAt: 3 }, { state: 'needs_attention', nextDueAt: null },
  ] as const
  expect([...tasks].sort(compareNextRun)).toEqual([tasks[3], tasks[2], tasks[1], tasks[0]])
})

test('run previews do not spill structured payloads or bury errors',()=>{
  expect(runPreview({status:'succeeded',resultSummary:'{"rows":[4]}',error:null})).toBe('Structured result')
  expect(runPreview({status:'succeeded',resultSummary:'  A note  ',error:null})).toBe('A note')
  expect(runPreview({status:'failed',resultSummary:'A note',error:{code:'execution_failed',retryable:false,message:'Unable to load'}})).toBe('Unable to load')
})
