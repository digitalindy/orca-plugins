import { assert, test } from 'orca/testing'
import { clockAngles, countdown, isSessionLimit, pace, percent, runsOut, schedule, stale } from './pace.ts'
import type { Limit, Provider } from './protocol.ts'

const minute = 60_000
const now = 1800000000000
const reset = now + 150 * minute
const row: Limit = { label: '5h session', used: 75, minutes: 300, reset, resetDescription: null }
const provider: Provider = { id: 'claude', name: 'Claude', cached: false, updatedAt: now, limits: [row] }

test('pace tracks elapsed window time independent of quota consumed', () => {
  assert.equal(pace(row, now - 150 * minute), 0)
  assert.equal(pace(row, now), 50)
  assert.equal(pace({ ...row, used: 1 }, now + 75 * minute), 75)
})

test('missing, future and expired windows have no pace', () => {
  assert.equal(pace({ ...row, minutes: null }, now), null)
  assert.equal(pace({ ...row, reset: null }, now), null)
  assert.equal(pace(row, now - 151 * minute), null)
  assert.equal(pace(row, reset), null)
  assert.equal(pace(row, reset + 1), null)
})

test('projects exhaustion from the reading, even when viewed later', () => {
  assert.equal(runsOut(row, provider, now), now + 50 * minute)
  assert.equal(runsOut(row, provider, now + 5 * minute), now + 50 * minute)
  assert.equal(runsOut({ ...row, used: 50 }, provider, now), reset)
  assert.equal(runsOut({ ...row, used: 25 }, provider, now)! > reset, true)
})

test('does not predict from exhausted, empty, cached or stale readings', () => {
  for (const used of [0, 100, 110]) assert.equal(runsOut({ ...row, used }, provider, now), null)
  assert.equal(runsOut({ ...row, reset: null }, provider, now), null)
  assert.equal(runsOut(row, { ...provider, cached: true }, now), null)
  assert.equal(runsOut(row, { ...provider, updatedAt: null }, now), null)
  assert.equal(stale(provider, now + 15 * minute), true)
  assert.equal(runsOut(row, provider, now + 15 * minute), null)
})

test('sorts imminent resets, grouping only simultaneous limits on the same provider', () => {
  const second = { ...provider, id: 'codex', name: 'Codex' }
  const first = { ...provider, limits: [
    row, { ...row, label: 'Another limit' }, { ...row, reset: null },
    { ...row, reset: now }, { ...row, label: 'Soon', reset: now + minute }
  ] }
  const events = schedule([first, second], now)
  assert.deepEqual(events.map(event => [event.provider.name, event.labels]), [
    ['Claude', ['Soon']], ['Claude', ['5h session', 'Another limit']], ['Codex', ['5h session']]
  ])
})

test('splits sub-day session resets from multi-day resets and computes clock angles', () => {
  const weekly: Limit = { label: 'Weekly', used: 20, minutes: 7 * 1440, reset: now + 3 * 1440 * minute, resetDescription: null }
  const daily: Limit = { label: 'Daily', used: 10, minutes: 1440, reset: now + 1440 * minute, resetDescription: null }
  const unknown: Limit = { label: 'Ad hoc', used: 5, minutes: null, reset: now + 120 * minute, resetDescription: null }
  const mixed = { ...provider, limits: [row, weekly, daily, unknown] }
  assert.equal(isSessionLimit(row), true)
  assert.equal(isSessionLimit(daily), false)
  assert.equal(isSessionLimit(unknown), false)
  assert.deepEqual(schedule([mixed], now, 'session').map(event => event.labels), [['5h session']])
  assert.deepEqual(schedule([mixed], now, 'multiday').map(event => event.labels), [['Ad hoc'], ['Daily'], ['Weekly']])

  const threeThirty = new Date(2026, 11, 18, 15, 30, 0).getTime()
  assert.deepEqual(clockAngles(threeThirty), { hour: 105, minute: 180 })
  const midnight = new Date(2026, 11, 18, 0, 0, 0).getTime()
  assert.deepEqual(clockAngles(midnight), { hour: 0, minute: 0 })
})

test('countdowns and near-empty or near-full readings do not round to zero or full', () => {
  assert.equal(countdown(45_000), '<1m')
  assert.equal(countdown(90 * minute), '1h 30m')
  assert.equal(countdown(26 * 60 * minute), '1d 2h')
  assert.equal(percent(0.01), '<1%')
  assert.equal(percent(99.9), '>99%')
  assert.equal(percent(100), '100%')
})
