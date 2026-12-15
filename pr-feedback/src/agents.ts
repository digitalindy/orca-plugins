import type { Agent, AgentState } from './orcaCli.ts'

export type ChatAgent = Extract<Agent, { kind: 'chat' }>

/** A turn in progress: working, or stopped mid-turn on a person (blocked or waiting). */
export function isBusy(state: AgentState): boolean {
  return state !== 'done'
}

/** The chat in a worktree that gets its PR's feedback: the most recently active one. */
export function pickChat(agents: Agent[], worktreeId: string): ChatAgent | undefined {
  const chats = agents.filter((agent): agent is ChatAgent => agent.kind === 'chat' && agent.worktreeId === worktreeId)
  return chats.sort((a, b) => b.updatedAt - a.updatedAt)[0]
}

/** States are sampled each tick, so a turn may have started up to a tick before it was seen. */
const START_MARGIN_MS = 15_000
/** An agent's last `gh` comment can land a little after its turn is seen to end. */
const END_MARGIN_MS = 45_000
const KEEP_MS = 6 * 60 * 60 * 1000

type Spell = { start: number; end: number | null }

/**
 * When agents in each worktree were working, from the states sampled each tick. An agent posts
 * with your `gh` login, so a comment of yours made while one worked is taken to be the agent's.
 */
export class WorkSpells {
  private readonly spells = new Map<string, Spell[]>()

  /** Records which worktrees have a busy agent now. */
  observe(agents: Agent[], now: number): void {
    const busy = new Set(agents.filter((agent) => isBusy(agent.state)).map((agent) => agent.worktreeId))
    for (const worktreeId of busy) {
      this.start(worktreeId, now)
    }
    for (const [worktreeId, spells] of this.spells) {
      const open = spells.at(-1)
      if (open !== undefined && open.end === null && !busy.has(worktreeId)) {
        open.end = now
      }
      const kept = spells.filter((spell) => spell.end === null || spell.end > now - KEEP_MS)
      this.spells.set(worktreeId, kept)
    }
  }

  /** Opens a spell unless one is open, as when a message has just started a turn. */
  start(worktreeId: string, now: number): void {
    const spells = this.spells.get(worktreeId) ?? []
    const open = spells.at(-1)
    if (open === undefined || open.end !== null) {
      spells.push({ start: now, end: null })
    }
    this.spells.set(worktreeId, spells)
  }

  wasWorking(worktreeId: string, at: number, now: number): boolean {
    const spells = this.spells.get(worktreeId) ?? []
    return spells.some((spell) => spell.start - START_MARGIN_MS <= at && at <= (spell.end ?? now) + END_MARGIN_MS)
  }
}
