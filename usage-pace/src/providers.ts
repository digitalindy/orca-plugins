import type { Limit, Provider, Usage } from './protocol.ts'

type Fields = Record<string, unknown>

function object(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function label(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function title(key: string): string {
  return key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/^./, c => c.toUpperCase())
}

const names = new Map(Object.entries({
  'opencode-go': 'OpenCode Go', minimax: 'MiniMax', deepseek: 'DeepSeek',
  zcode: 'ZCode', copilot: 'Copilot', codex: 'Codex', claude: 'Claude'
}))

function duration(minutes: number): string {
  if (minutes === 10080) return 'Weekly'
  if (minutes % 1440 === 0) return minutes / 1440 + 'd'
  if (minutes % 60 === 0) return minutes / 60 + 'h'
  return minutes + 'm'
}

function limit(key: string, data: unknown): Limit | null {
  if (!object(data) || typeof data.usedPercent !== 'number' || !Number.isFinite(data.usedPercent)
      || data.usedPercent < 0) return null
  const minutes = positive(data.windowMinutes)
  const reset = positive(data.resetsAt)
  let name = label(data.name) ?? title(key)
  if (key === 'session' && minutes) name = duration(minutes) + ' session'
  if (key === 'bucket' && minutes) {
    const group = label(data.group)?.replace(/ models$/i, '')
    if (group) name = group + ' · ' + duration(minutes)
    else if (!/weekly|monthly|daily|\b\d+[dhm]\b/i.test(name)) name += ' · ' + duration(minutes)
  }
  return {
    label: name,
    used: data.usedPercent,
    minutes,
    reset: reset && Number.isFinite(new Date(reset).getTime()) ? reset : null,
    resetDescription: label(data.resetDescription)
  }
}

function limits(data: Fields): Limit[] {
  const buckets = Array.isArray(data.buckets)
    ? data.buckets.map(item => limit('bucket', item)).filter(item => item !== null)
    : []
  const rows = [...buckets]
  for (const [key, value] of Object.entries(data)) {
    const row = limit(key, value)
    if (!row) continue
    // Antigravity mirrors one model group's buckets in the summary fields.
    // Keep distinct named buckets even if they have identical percentages.
    if (['session', 'weekly', 'monthly'].includes(key) && buckets.some(bucket =>
      row.minutes === bucket.minutes && row.reset === bucket.reset && row.used === bucket.used
    )) continue
    rows.push(row)
  }
  return rows.sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity))
}

function provider(data: Fields, id: string): Provider {
  return {
    id, name: names.get(id) ?? title(id), updatedAt: positive(data.updatedAt),
    cached: !!data.error || (!!data.status && data.status !== 'ok'),
    limits: limits(data)
  }
}

// Hiding Antigravity in Orca's status bar can empty the summary while the
// provider window still has a saved reading. Never borrow a different login.
function savedAntigravity(entries: unknown, account: unknown): Provider | null {
  if (!Array.isArray(entries)) return null
  const activeId = object(account) ? account.activeAccountId : null
  for (const entry of entries) {
    if (!object(entry) || entry.active !== true || !object(entry.rateLimits)) continue
    if (activeId && entry.accountId !== activeId) continue
    if (entry.rateLimits.provider !== 'antigravity') continue
    const row = provider(entry.rateLimits, 'antigravity')
    if (row.limits.length) return { ...row, cached: true }
  }
  return null
}

/** A system sign-in and an Orca-managed account can point to the same subscription. */
function sameSignIn(accounts: unknown, first: unknown, second: unknown): boolean {
  if (!object(accounts) || !Array.isArray(accounts.accounts)) return false
  const managed = accounts.accounts.filter(object)
  const find = (id: unknown) => typeof id === 'string' && id.endsWith('-system-default')
    ? accounts.systemDefault
    : managed.find(item => item.id === id)
  const a = find(first)
  const b = find(second)
  return object(a) && object(b) && !!a.providerAccountId && a.providerAccountId === b.providerAccountId
    && (a.workspaceAccountId ?? a.providerAccountId) === (b.workspaceAccountId ?? b.providerAccountId)
}

export function parseUsage(input: unknown): Usage {
  if (!object(input) || input.ok !== true || !object(input.result) || !object(input.result.rateLimits)) {
    throw new Error('Missing rate limits')
  }
  const accounts = input.result
  const rates = input.result.rateLimits
  const summaries = new Map<string, Provider>()
  for (const data of Object.values(rates)) {
    if (!object(data) || typeof data.provider !== 'string') continue
    summaries.set(data.provider, provider(data, data.provider))
  }
  if (!summaries.get('antigravity')?.limits.length) {
    const saved = savedAntigravity(rates.antigravityAccounts, accounts.antigravity)
    if (saved) summaries.set(saved.id, saved)
  }
  const providers: Provider[] = []
  const unavailable: string[] = []
  for (const row of summaries.values()) {
    if (row.limits.length) providers.push(row)
    else unavailable.push(row.name)
  }
  // Additional account snapshots are separate from the active provider.
  // Do not send account IDs, emails or the provider's raw errors to the UI.
  for (const key of ['inactiveClaudeAccounts', 'inactiveCodexAccounts', 'antigravityAccounts']) {
    const list = rates[key]
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (!object(entry) || entry.active || !object(entry.rateLimits)) continue
      const id = entry.rateLimits.provider
      if (typeof id !== 'string') continue
      const row = provider(entry.rateLimits, id)
      if (!row.limits.length) continue
      const source = accounts[id]
      const index = providers.filter(item => item.id === id).length
      if (index && object(source)) {
        const primary = source.activeAccountId ?? id + '-system-default'
        if (entry.accountId === primary || sameSignIn(source, primary, entry.accountId)) continue
      }
      const system = String(entry.accountId).endsWith('-system-default')
      row.name += ' · ' + (system ? 'System' : 'Account ' + (index + 1))
      providers.push(row)
    }
  }
  return { providers, unavailable }
}
