import { assert, test } from 'orca/testing'
import { countdown, pace, percent, runsOut, schedule, stale } from './pace.ts'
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

test('countdowns and near-empty or near-full readings do not round to zero or full', () => {
  assert.equal(countdown(45_000), '<1m')
  assert.equal(countdown(90 * minute), '1h 30m')
  assert.equal(countdown(26 * 60 * minute), '1d 2h')
  assert.equal(percent(0.01), '<1%')
  assert.equal(percent(99.9), '>99%')
  assert.equal(percent(100), '100%')
})
