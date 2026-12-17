import { assert, test } from 'orca/testing'
import { calendarDays, localDay, monthStart } from './calendar.ts'
import { schedule } from './pace.ts'
import type { Provider } from './protocol.ts'

test('marks the local day even when there are no resets, including leap day', () => {
  const now = new Date(2024, 1, 29, 23, 59).getTime()
  const cells = calendarDays(now, now, [])
  assert.equal(cells.filter(cell => cell.inMonth).length, 29)
  assert.deepEqual(cells.filter(cell => cell.today).map(cell => cell.number), [29])
  assert.equal(new Date(cells[0].time).getDay(), 0)
  assert.equal(new Date(cells.at(-1)!.time).getDay(), 6)
})

test('uses local calendar dates across clock changes and six-week months', () => {
  const march = new Date(2025, 2, 1).getTime()
  const cells = calendarDays(march, march, [])
  assert.equal(cells.length, 42)
  const days = cells.filter(cell => cell.inMonth)
  assert.equal(days.length, 31)
  days.forEach((cell, index) => {
    assert.equal(cell.time, localDay(new Date(2025, 2, index + 1, 23, 59).getTime()))
  })
})

test('navigation rolls over the year without skipping a month from the 31st', () => {
  const now = new Date(2026, 11, 31, 18).getTime()
  const january = monthStart(now, 1)
  assert.equal(january, new Date(2027, 0, 1).getTime())
  assert.equal(monthStart(january, -1), monthStart(now))
  const tomorrow = calendarDays(january, january, []).filter(cell => cell.today)
  assert.deepEqual(tomorrow.map(cell => cell.number), [1])
})

test('shows one icon per provider, keeps every reset and separates local midnight', () => {
  const now = new Date(2026, 11, 31, 12).getTime()
  const tonight = new Date(2026, 11, 31, 23, 59).getTime()
  const midnight = new Date(2027, 0, 1).getTime()
  const limit = (reset: number, label: string) => ({ reset, label, used: 20, minutes: 300, resetDescription: null })
  const claude: Provider = {
    id: 'claude', name: 'Claude', updatedAt: now, cached: false,
    limits: [limit(tonight, 'Weekly'), limit(tonight - 60_000, 'Session'), limit(midnight, 'Monthly')]
  }
  const codex = { ...claude, id: 'codex', name: 'Codex', limits: [limit(tonight, 'Weekly')] }
  const cells = calendarDays(now, now, schedule([claude, codex], now))
  const today = cells.find(cell => cell.today)!
  assert.equal(today.resets.length, 3)
  assert.deepEqual(today.providers.map(provider => provider.id), ['claude', 'codex'])
  const next = cells.find(cell => cell.time === midnight)!
  assert.equal(next.inMonth, false)
  assert.deepEqual(next.resets.map(reset => reset.labels), [['Monthly']])
})
