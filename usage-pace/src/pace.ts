import type { Limit, Provider } from './protocol.ts'

const MINUTE = 60_000

export function pace(limit: Limit, now: number) {
  const { reset, minutes } = limit
  if (!reset || reset <= now || !minutes) return null
  const start = reset - minutes * MINUTE
  if (start > now) return null
  return (now - start) / (reset - start) * 100
}

export function stale(provider: Provider, now: number): boolean {
  return provider.cached || !provider.updatedAt || now - provider.updatedAt >= 15 * MINUTE
}

// Project the average from window start to the actual sample, not the last UI refresh.
export function runsOut(limit: Limit, provider: Provider, now: number): number | null {
  const { reset, minutes, used } = limit
  const { updatedAt } = provider
  if (!reset || !minutes || !updatedAt || used <= 0 || used >= 100 || reset <= now
      || updatedAt > now || stale(provider, now)) return null
  const start = reset - minutes * MINUTE
  if (updatedAt <= start) return null
  return start + (updatedAt - start) * 100 / used
}

export function percent(n: number): string {
  if (n > 0 && n < 1) return '<1%'
  if (n < 100 && n > 99) return '>99%'
  return Math.round(n) + '%'
}

export function countdown(ms: number): string {
  if (ms < MINUTE) return '<1m'
  const minutes = Math.floor(ms / MINUTE)
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return Math.floor(hours / 24) + 'd' + (hours % 24 ? ' ' + hours % 24 + 'h' : '')
  if (hours) return hours + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '')
  return minutes + 'm'
}

export type ResetScope = 'all' | 'session' | 'multiday'

const DAY_MINUTES = 24 * 60

export function isSessionLimit(limit: Limit): boolean {
  return limit.minutes !== null && limit.minutes < DAY_MINUTES
}

export function clockAngles(at: number) {
  const date = new Date(at)
  const seconds = date.getSeconds()
  const minutes = date.getMinutes() + seconds / 60
  const hours = (date.getHours() % 12) + minutes / 60
  return { hour: hours * 30, minute: minutes * 6 }
}

export function schedule(providers: Provider[], now: number, scope: ResetScope = 'all') {
  const events: { provider: Provider; reset: number; labels: string[] }[] = []
  for (const provider of providers) {
    for (const limit of provider.limits) {
      const { reset, label } = limit
      if (!reset || reset <= now) continue
      if (scope === 'session' && !isSessionLimit(limit)) continue
      if (scope === 'multiday' && isSessionLimit(limit)) continue
      const existing = events.find(event => event.provider === provider && event.reset === reset)
      if (existing) existing.labels.push(label)
      else events.push({ provider, reset, labels: [label] })
    }
  }
  return events.sort((a, b) => a.reset - b.reset)
}
