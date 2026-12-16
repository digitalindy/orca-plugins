import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickChat, WorkSpells } from './agents.ts'
import type { Agent } from './orcaCli.ts'

test('feedback goes to the most recently active chat in the worktree regardless of state', () => {
  const agents: Agent[] = [
    { kind: 'chat', sessionId: 'old', state: 'done', worktreeId: 'wt', updatedAt: 1 },
    { kind: 'chat', sessionId: 'busy', state: 'working', worktreeId: 'wt', updatedAt: 2 },
    { kind: 'chat', sessionId: 'other', state: 'done', worktreeId: 'elsewhere', updatedAt: 3 },
    { kind: 'terminal', state: 'done', worktreeId: 'wt' }
  ]
  assert.equal(pickChat(agents, 'wt')?.sessionId, 'busy')
  assert.equal(pickChat(agents, 'none'), undefined)
})

test('a comment counts as an agent’s while it works and for a margin after', () => {
  const spells = new WorkSpells()
  const working: Agent[] = [{ kind: 'terminal', state: 'working', worktreeId: 'wt' }]
  const done: Agent[] = [{ kind: 'terminal', state: 'done', worktreeId: 'wt' }]
  spells.observe(working, 100_000)
  spells.observe(done, 200_000)
  assert.equal(spells.wasWorking('wt', 150_000, 300_000), true)
  assert.equal(spells.wasWorking('wt', 240_000, 300_000), true)
  assert.equal(spells.wasWorking('wt', 260_000, 300_000), false)
  assert.equal(spells.wasWorking('wt', 50_000, 300_000), false)
  assert.equal(spells.wasWorking('elsewhere', 150_000, 300_000), false)
})

test('a message the plugin sends starts a spell before the next sample sees it', () => {
  const spells = new WorkSpells()
  spells.start('wt', 100_000)
  assert.equal(spells.wasWorking('wt', 110_000, 110_000), true)
})
