import type { schedule } from './pace.ts'

type Events = ReturnType<typeof schedule>

export function localDay(time: number) {
  return new Date(time).setHours(0, 0, 0, 0)
}

export function monthStart(time: number, offset = 0) {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth() + offset, 1).getTime()
}

// Construct each day in local time. A clock change can make a day shorter or longer than 24 hours.
export function calendarDays(month: number, now: number, events: Events) {
  const first = new Date(monthStart(month))
  const year = first.getFullYear()
  const index = first.getMonth()
  const length = new Date(year, index + 1, 0).getDate()
  const cells = Math.ceil((first.getDay() + length) / 7) * 7
  const today = localDay(now)
  const byDay = new Map<number, Events>()
  for (const event of events) {
    const key = localDay(event.reset)
    const list = byDay.get(key) ?? []
    list.push(event)
    byDay.set(key, list)
  }
  return Array.from({ length: cells }, (_, i) => {
    const date = new Date(year, index, 1 + i - first.getDay())
    const time = date.getTime()
    const resets = byDay.get(time) ?? []
    // Several accounts or windows for one provider share a single icon.
    const providers = new Map(resets.map(({ provider }) => [provider.id, provider]))
    return {
      time, number: date.getDate(), inMonth: date.getMonth() === index, today: time === today,
      resets, providers: [...providers.values()]
    }
  })
}
