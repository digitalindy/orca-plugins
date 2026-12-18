import { calendarDays, localDay, monthStart } from './calendar.ts'
import { clockAngles, countdown, pace, percent, runsOut, schedule, stale } from './pace.ts'
import type { Limit, Provider, Usage } from './protocol.ts'

const main = document.querySelector('main')!
const notice = document.querySelector<HTMLElement>('#notice')!
const refresh = document.querySelector<HTMLButtonElement>('#refresh')!
const providers = document.querySelector<HTMLButtonElement>('#providers')!
const resets = document.querySelector<HTMLButtonElement>('#resets')!
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const monthTitle = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
const states = new Map<string, boolean>()
let usage: Usage | undefined
let byTime = false
let failed = false
let shownMonth: number | null = null
let selectedDay: number | null = null

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function span(text: string, className = '') {
  return element('span', className, text)
}

function day(at: number, now: number) {
  const today = new Date(now)
  if (today.toDateString() === new Date(at).toDateString()) return 'Today'
  today.setDate(today.getDate() + 1)
  return today.toDateString() === new Date(at).toDateString() ? 'Tomorrow' : date.format(at)
}

function timestamp(at: number, text: string) {
  const time = element('time', '', text)
  time.dateTime = new Date(at).toISOString()
  time.title = new Date(at).toLocaleString()
  return time
}

function mark(provider: Provider) {
  const icon = span(provider.name[0], 'mark')
  icon.dataset.provider = provider.id
  icon.setAttribute('aria-hidden', 'true')
  return icon
}

function meter(used: number, target: number | null) {
  const bar = element('div', 'bar')
  bar.setAttribute('aria-hidden', 'true')
  const fill = span('', 'fill')
  fill.style.width = Math.min(used, target ?? 100) + '%'
  bar.append(fill)
  if (target !== null) {
    if (used > target) {
      const excess = span('', 'excess')
      excess.style.width = Math.min(100, used) - target + '%'
      bar.append(excess)
    }
    const tick = span('', 'tick')
    tick.style.left = target + '%'
    bar.append(tick)
  }
  return bar
}

function insight(row: Limit, provider: Provider, now: number, target: number | null) {
  const info = element('div', 'insight')
  const { used, reset } = row
  info.append(span(percent(Math.max(0, 100 - used)) + ' remaining', 'balance'))
  if (target !== null) {
    const gap = Math.round(used - target)
    info.append(' · ', gap === 0 ? 'On pace' : Math.abs(gap) + (Math.abs(gap) === 1 ? ' pt' : ' pts') +
      (gap > 0 ? ' over pace' : ' under pace'))
  } else {
    info.append(element('p', '', 'Pace needs a window length and a reset time.'))
  }
  const end = failed ? null : runsOut(row, provider, now)
  if (used >= 100) {
    info.append(element('p', '', 'Limit reached.'))
  } else if (end && reset && provider.updatedAt) {
    const prediction = end >= reset ? 'At this rate, your quota should last until reset.'
      : end > now ? 'At this rate, you could hit the limit in ' + countdown(end - now) + '.'
      : 'Estimated ' + countdown(end - provider.updatedAt) + ' left at ' + clock.format(provider.updatedAt)
        + '. Waiting for a new reading.'
    info.append(element('p', '', prediction))
  }
  return info
}

function windowRow(row: Limit, provider: Provider, now: number) {
  const { reset, used } = row
  const target = pace(row, now)
  const expired = reset !== null && reset <= now
  const item = element('details', 'limit')
  const summary = element('summary')
  const top = element('div', 'line')
  const values = span('', 'values')
  const over = target !== null && Math.round(used - target) > 0
  values.append(span(percent(used) + ' used', over ? 'over' : ''))
  if (target !== null) values.append(span(' · ' + percent(target) + ' pace', 'muted'))
  top.append(span(row.label, 'label'), values)
  summary.append(top, meter(used, target))
  const bottom = element('div', 'line reset')
  if (reset && !expired) {
    bottom.append(span('Resets in ' + countdown(reset - now), 'countdown'),
      timestamp(reset, day(reset, now) + ' · ' + clock.format(reset)))
  } else if (expired) {
    bottom.append('Reset passed · waiting for new usage')
  } else {
    bottom.append(row.resetDescription ? 'Resets ' + row.resetDescription : 'Reset time unavailable')
  }
  summary.append(bottom)
  summary.title = 'Show remaining quota and pace details'
  item.append(summary, expired ? element('div', 'insight', 'Last reading before reset.') : insight(row, provider, now, target))
  item.dataset.key = provider.name + '/' + row.label
  return item
}

function providerGroup(provider: Provider, now: number) {
  const section = element('details', 'provider')
  section.open = true
  section.dataset.key = provider.name
  const header = element('summary', 'provider-heading')
  header.append(mark(provider), element('strong', '', provider.name))
  const age = provider.updatedAt ? now - provider.updatedAt : null
  const when = age === null ? 'Unknown' : age < 60_000 ? 'Just now' : countdown(age) + ' ago'
  const updated = span((provider.cached ? 'Cached · ' : '') + when, 'age')
  if (stale(provider, now)) updated.classList.add('over')
  if (provider.updatedAt) updated.title = 'Last reading: ' + new Date(provider.updatedAt).toLocaleString()
  header.append(updated, span('', 'chevron'))
  section.append(header, ...provider.limits.map(row => windowRow(row, provider, now)))
  return section
}

function providerView(data: Usage, now: number) {
  const legend = element('div', 'legend')
  legend.append(span('Used', 'key-used'), span('Even pace', 'key-pace'), span('Over pace', 'key-over'))
  legend.title = 'Even pace is the percentage of this window that has elapsed. Select any limit for details.'
  main.append(legend, ...data.providers.map(provider => providerGroup(provider, now)))
}

function calendar(events: ReturnType<typeof schedule>, now: number) {
  const month = shownMonth ?? monthStart(now)
  const section = element('section', 'calendar')
  section.setAttribute('aria-label', 'Reset calendar')
  const controls = element('div', 'month-controls')
  const heading = element('strong', '', monthTitle.format(month))
  heading.setAttribute('aria-live', 'polite')
  controls.append(heading)
  for (const offset of [0, -1, 1]) {
    const name = offset === 0 ? 'Today' : offset < 0 ? 'Previous month' : 'Next month'
    const button = element('button', '', offset === 0 ? 'Today' : '')
    button.id = offset === 0 ? 'today' : offset < 0 ? 'previous-month' : 'next-month'
    button.setAttribute('aria-label', name)
    button.title = offset === 0 ? 'Today · ' + date.format(now) : name
    if (offset) button.append(span('', 'chevron'))
    button.onclick = () => {
      shownMonth = offset ? monthStart(month, offset) : null
      selectedDay = null
      render()
    }
    controls.append(button)
  }
  const grid = element('div', 'month-grid')
  for (const weekday of ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']) {
    grid.append(span(weekday, 'weekday'))
  }
  for (const day of calendarDays(month, now, events)) {
    const active = day.resets.length > 0
    const cell = element(active ? 'button' : 'div', 'day')
    cell.append(span(String(day.number), 'number'))
    if (!day.inMonth) cell.classList.add('adjacent')
    if (day.today) cell.setAttribute('aria-current', 'date')
    const label = (day.today ? 'Today · ' : '') + date.format(day.time)
    if (active) {
      const marks = span('', 'day-icons')
      marks.append(...day.providers.map(mark))
      cell.append(marks)
      cell.id = 'day-' + day.time
      cell.setAttribute('aria-pressed', String(day.time === selectedDay))
      const details = day.resets.map(event =>
        clock.format(event.reset) + ' · ' + event.provider.name + ' · ' + event.labels.join(', '))
      cell.title = [label, ...details].join('\n')
      cell.setAttribute('aria-label', [label, ...details].join(', '))
      cell.onclick = () => {
        selectedDay = selectedDay === day.time ? null : day.time
        render()
      }
    } else {
      cell.title = label
    }
    grid.append(cell)
  }
  section.append(controls, grid)
  return section
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const HOUR_MS = 60 * 60_000

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

function polar(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = (angleDeg - 90) * Math.PI / 180
  return { x: +(cx + radius * Math.cos(rad)).toFixed(2), y: +(cy + radius * Math.sin(rad)).toFixed(2) }
}

function resetRow(reset: number, provider: Provider, labels: string[], now: number) {
  const entry = element('article')
  const times = element('div', 'times')
  times.append(timestamp(reset, clock.format(reset)), span('in ' + countdown(reset - now), 'muted'))
  const body = element('div', 'event')
  const title = element('div', 'event-name')
  title.append(mark(provider), element('strong', '', provider.name))
  if (stale(provider, now)) title.append(span('Cached', 'over'))
  body.append(title, element('div', 'muted', labels.join(', ')))
  entry.append(times, body)
  return entry
}

function analogClock(events: ReturnType<typeof schedule>, now: number) {
  const cx = 56
  const cy = 56
  const track = 39
  const face = svg('svg', { class: 'analog-clock', viewBox: '0 0 112 112', 'aria-hidden': 'true' })
  face.append(svg('circle', { class: 'clock-dial', cx, cy, r: 52 }))

  for (let i = 0; i < 12; i++) {
    const angle = i * 30
    const inner = polar(cx, cy, i % 3 === 0 ? 44 : 46, angle)
    const outer = polar(cx, cy, 49, angle)
    face.append(svg('line', {
      class: i % 3 === 0 ? 'clock-tick major' : 'clock-tick',
      x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y
    }))
  }

  const nowAngles = clockAngles(now)
  const soonest = events[0]
  if (soonest && soonest.reset - now <= 12 * HOUR_MS) {
    const sweep = Math.min(359.5, Math.max(1, ((soonest.reset - now) / (12 * HOUR_MS)) * 360))
    const start = polar(cx, cy, track, nowAngles.hour)
    const end = polar(cx, cy, track, nowAngles.hour + sweep)
    const large = sweep > 180 ? 1 : 0
    face.append(
      svg('path', {
        class: 'clock-wedge',
        d: `M ${cx} ${cy} L ${start.x} ${start.y} A ${track} ${track} 0 ${large} 1 ${end.x} ${end.y} Z`
      }),
      svg('path', {
        class: 'clock-arc',
        d: `M ${start.x} ${start.y} A ${track} ${track} 0 ${large} 1 ${end.x} ${end.y}`
      })
    )
  }

  const minuteEnd = polar(cx, cy, 35, nowAngles.minute)
  const hourEnd = polar(cx, cy, 23, nowAngles.hour)
  face.append(
    svg('line', { class: 'clock-hand minute', x1: cx, y1: cy, x2: minuteEnd.x, y2: minuteEnd.y }),
    svg('line', { class: 'clock-hand hour', x1: cx, y1: cy, x2: hourEnd.x, y2: hourEnd.y }),
    svg('circle', { class: 'clock-center', cx, cy, r: 2.8 })
  )

  for (const event of events) {
    const pin = polar(cx, cy, track, clockAngles(event.reset).hour)
    const marker = svg('circle', { class: 'clock-marker', 'data-provider': event.provider.id, cx: pin.x, cy: pin.y, r: 4.2 })
    marker.append(svg('title'))
    marker.firstChild!.textContent = `${event.provider.name} · ${event.labels.join(', ')} · ${clock.format(event.reset)}`
    face.append(marker)
  }
  return face
}

function sessionClock(events: ReturnType<typeof schedule>, now: number) {
  const section = element('section', 'session-clock')
  section.setAttribute('aria-label', 'Session resets')
  const list = element('div', 'session-list')
  const heading = element('div', 'session-heading')
  heading.append(element('strong', '', 'Session resets'), span(clock.format(now), 'muted'))
  list.append(heading)
  if (events.length) {
    for (const { reset, provider, labels } of events) list.append(resetRow(reset, provider, labels, now))
  } else {
    list.append(element('div', 'muted session-empty', 'No active session reset'))
  }
  section.append(analogClock(events, now), list)
  return section
}

function resetView(data: Usage, now: number) {
  const sessionEvents = schedule(data.providers, now, 'session')
  const events = schedule(data.providers, now, 'multiday')
  if (!events.some(event => localDay(event.reset) === selectedDay)) selectedDay = null
  main.append(sessionClock(sessionEvents, now), calendar(events, now))
  let lastDay: number | null = null
  for (const { reset, provider, labels } of events) {
    const key = localDay(reset)
    if (selectedDay !== null && key !== selectedDay) continue
    if (key !== lastDay) {
      const heading = element('h2', 'line', day(reset, now))
      if (selectedDay !== null) {
        const clear = element('button', 'clear', 'All resets')
        clear.id = 'all-resets'
        clear.onclick = () => {
          const dayId = 'day-' + selectedDay
          selectedDay = null
          render()
          document.getElementById(dayId)?.focus()
        }
        heading.append(clear)
      }
      main.append(heading)
      lastDay = key
    }
    main.append(resetRow(reset, provider, labels, now))
  }
  if (selectedDay === null && !events.length) main.append(element('p', 'note', 'No upcoming multi-day resets.'))
  if (selectedDay !== null) return
  const missing = data.providers.flatMap(p => p.limits.filter(row => !row.reset || row.reset <= now)
    .map(row => p.name + ' · ' + row.label))
  if (missing.length) main.append(element('h2', '', 'No upcoming reset time'), element('p', 'note', missing.join('\n')))
}

function render() {
  if (!usage) return
  const now = Date.now()
  for (const old of main.querySelectorAll('details')) states.set(old.dataset.key!, old.open)
  const focus = document.activeElement?.closest('details')?.dataset.key
  const calendarFocus = document.activeElement?.closest('.calendar button, #all-resets')?.id
  main.replaceChildren()
  if (byTime) resetView(usage, now)
  else if (usage.providers.length) providerView(usage, now)
  if (!usage.providers.length) {
    main.append(element('p', 'note', 'No usage limits yet. Check your provider sign-ins in Orca, then refresh.'))
  }
  if (calendarFocus) document.getElementById(calendarFocus)?.focus({ preventScroll: true })
  if (usage.unavailable.length && !(byTime && selectedDay !== null)) {
    const more = element('details', 'unavailable')
    more.dataset.key = 'unavailable'
    more.append(element('summary', '', 'No usage data (' + usage.unavailable.length + ')'),
      element('p', 'note', usage.unavailable.join(', ')))
    main.append(more)
  }
  for (const item of main.querySelectorAll('details')) {
    const key = item.dataset.key!
    item.open = states.get(key) ?? item.open
    if (key === focus) item.querySelector('summary')?.focus({ preventScroll: true })
  }
}

function view(schedule: boolean) {
  if (byTime === schedule) return
  byTime = schedule
  providers.setAttribute('aria-pressed', String(!byTime))
  resets.setAttribute('aria-pressed', String(byTime))
  render()
  window.scrollTo(0, 0)
}

async function load() {
  if (refresh.disabled) return
  refresh.disabled = true
  try {
    usage = await orca.plugin.request('usage.read')
    failed = false
    notice.textContent = ''
  } catch {
    failed = true
    notice.textContent = (usage ? 'Showing the last reading. ' : '') +
      'Couldn’t read usage. Check that the Orca CLI is available and refresh.'
  } finally {
    refresh.disabled = false
  }
  render()
}

providers.onclick = () => view(false)
resets.onclick = () => view(true)
refresh.onclick = load
void load()
// The HTML frame closes with the sidebar. No worker or refresh loop needs to stay alive.
window.setInterval(load, 60_000)
