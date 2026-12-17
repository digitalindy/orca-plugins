import { assert, test } from 'orca/testing'
import { parseUsage } from './providers.ts'

const session = { usedPercent: 45, windowMinutes: 300, resetsAt: 1800000000000 }
const weekly = { usedPercent: 22, windowMinutes: 10080, resetsAt: 1800100000000 }

test('reads named windows and filters out account, credential and error metadata', () => {
  const data = parseUsage({ ok: true, result: {
    rateLimits: {
      claude: {
        provider: 'claude', weekly, session, fableWeekly: { ...weekly, usedPercent: 77 },
        error: 'sensitive text', updatedAt: 1799990000000,
        usageMetadata: { email: 'private@example.org' }
      },
      opencodeGo: { provider: 'opencode-go', status: 'unavailable' },
      claudeTarget: { runtime: 'host' }, grokAuthConfigured: false
    }
  } })
  assert.deepEqual(data.unavailable, ['OpenCode Go'])
  assert.equal(data.providers.length, 1)
  const [provider] = data.providers
  assert.equal(provider.cached, true)
  assert.deepEqual(provider.limits.map(row => [row.label, row.used]), [
    ['5h session', 45], ['Weekly', 22], ['Fable Weekly', 77]
  ])
  assert.equal(JSON.stringify(data).includes('sensitive'), false)
  assert.equal(JSON.stringify(data).includes('private'), false)
})

test('drops mirrored summaries but retains distinct buckets and providers without summaries', () => {
  const bucket = { ...session, group: 'Gemini Models' }
  const main = { provider: 'antigravity', session, weekly, buckets: [
    bucket, { ...bucket, group: 'Claude and GPT models' }, { ...weekly, group: 'Gemini Models' }
  ] }
  const monthly = { usedPercent: 0, windowMinutes: 43200 }
  const { providers } = parseUsage({ ok: true, result: { rateLimits: {
    antigravity: main,
    antigravityAccounts: [{ active: true, rateLimits: main }],
    copilot: { provider: 'copilot', buckets: [
      { ...monthly, name: 'Chat' }, { ...monthly, name: 'Completions' }
    ] }
  } } })
  assert.deepEqual(providers.map(p => p.limits.map(row => row.label)), [
    ['Gemini · 5h', 'Claude and GPT · 5h', 'Gemini · Weekly'], ['Chat · 30d', 'Completions · 30d']
  ])
  assert.equal(providers[1].limits[0].reset, null)
})

test('uses the active Antigravity account when the status bar has no reading', () => {
  const active = {
    active: true, accountId: 'signed-in', email: 'private@example.org',
    rateLimits: {
      provider: 'antigravity', status: 'ok', updatedAt: 1799990000000, session, weekly,
      buckets: [
        { ...session, group: 'Gemini Models' }, { ...weekly, group: 'Gemini Models' },
        { ...session, group: 'Claude and GPT models', usedPercent: 0, resetsAt: null },
        { ...weekly, group: 'Claude and GPT models', usedPercent: 0, resetsAt: null }
      ]
    }
  }
  const empty = { provider: 'antigravity', status: 'unavailable', updatedAt: 0, session: null, weekly: null }
  for (const antigravity of [empty, undefined]) {
    const result = parseUsage({ ok: true, result: {
      antigravity: { activeAccountId: 'signed-in' },
      rateLimits: { antigravity, antigravityAccounts: [active] }
    } })
    assert.deepEqual(result.unavailable, [])
    assert.equal(result.providers.length, 1)
    const [provider] = result.providers
    assert.equal(provider.name, 'Antigravity')
    assert.equal(provider.cached, true)
    assert.equal(provider.updatedAt, active.rateLimits.updatedAt)
    assert.deepEqual(provider.limits.map(row => [row.label, row.used, row.reset]), [
      ['Gemini · 5h', 45, session.resetsAt], ['Claude and GPT · 5h', 0, null],
      ['Gemini · Weekly', 22, weekly.resetsAt], ['Claude and GPT · Weekly', 0, null]
    ])
    assert.equal(JSON.stringify(result).includes('signed-in'), false)
    assert.equal(JSON.stringify(result).includes('private'), false)
  }
})

test('prefers live Antigravity limits and ignores a previous active account after a switch', () => {
  const live = { provider: 'antigravity', status: 'ok', weekly, updatedAt: 1799990000000 }
  const old = { active: true, accountId: 'first', rateLimits: { ...live, session, updatedAt: 1799980000000 } }
  const { providers } = parseUsage({ ok: true, result: { rateLimits: {
    antigravity: live, antigravityAccounts: [old]
  } } })
  assert.equal(providers.length, 1)
  assert.equal(providers[0].cached, false)
  assert.deepEqual(providers[0].limits.map(row => row.label), ['Weekly'])
  const switched = parseUsage({ ok: true, result: {
    antigravity: { activeAccountId: 'second' },
    rateLimits: { antigravity: { provider: 'antigravity' }, antigravityAccounts: [old] }
  } })
  assert.deepEqual(switched, { providers: [], unavailable: ['Antigravity'] })
})

test('deduplicates system and managed aliases without merging separate workspaces', () => {
  const codex = { provider: 'codex', weekly }
  const { providers } = parseUsage({ ok: true, result: {
    codex: {
      activeAccountId: 'first',
      accounts: [
        { id: 'first', providerAccountId: 'user', workspaceAccountId: 'user' },
        { id: 'other', providerAccountId: 'user', workspaceAccountId: 'org' }
      ],
      systemDefault: { providerAccountId: 'user' }
    },
    rateLimits: {
      codex,
      inactiveCodexAccounts: [
        { accountId: 'codex-system-default', rateLimits: codex },
        { accountId: 'other', rateLimits: codex }
      ]
    }
  } })
  assert.deepEqual(providers.map(p => p.name), ['Codex', 'Codex · Account 2'])
})

test('invalid input does not masquerade as zero use or discard valid neighbors', () => {
  assert.throws(() => parseUsage({ ok: false, result: {} }))
  assert.throws(() => parseUsage({ ok: true, result: {} }))
  const { providers } = parseUsage({ ok: true, result: { rateLimits: {
    newTool: { provider: 'new-tool', weekly: { usedPercent: -1 }, monthly: { usedPercent: '0' },
      session: { usedPercent: 0, resetsAt: 0, windowMinutes: 0, resetDescription: 'Soon' },
      buckets: [null, {}, { usedPercent: NaN }] }
  } } })
  assert.deepEqual(providers[0].limits, [
    { label: 'Session', used: 0, minutes: null, reset: null, resetDescription: 'Soon' }
  ])
})
