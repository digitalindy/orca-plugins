import type { OrcaWorkerApi } from 'orca/worker'
import { type ChatAgent, pickChat, WorkSpells } from './agents.ts'
import { type Config, readConfig } from './config.ts'
import { applyCancelReason, detect, readiness } from './feedback.ts'
import { type CancelReason, fetchCancelReason, fetchOpenPullRequests, fetchSnapshot } from './github.ts'
import { emptyPrState, type PrState, PrStateSchema, type Snapshot } from './model.ts'
import { type Agent, listAgents, listRepoRemotes, listWorktrees, sendToChat, type Worktree } from './orcaCli.ts'
import { buildPrompt } from './prompt.ts'

/** A chat must have been done this long, so a message doesn't land as you start typing to it. */
const IDLE_GRACE_MS = 8_000
const STORAGE_PREFIX = 'pr:'

type Tracked = { snap: Snapshot; worktree: Worktree; state: PrState }

type Target = { ready: true; chat: ChatAgent } | { ready: false; reason: string }

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return String(error)
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** GitHub names are case-insensitive; Git branch names are not. */
function headKey(remote: string, branch: string): string {
  return `${remote.toLowerCase()}#${branch}`
}

/** Watches your open PRs that have an Orca worktree and sends their feedback to the chat there. */
export class Watcher {
  private readonly spells = new WorkSpells()
  /** When each chat was first seen done, for the idle grace. */
  private readonly doneSince = new Map<string, number>()
  /** Check run id → why it was cancelled; a finished check's annotations don't change. */
  private readonly cancelReasons = new Map<number, CancelReason>()
  /** PR key (`owner/name#123`) → what the last poll saw. */
  private readonly tracked = new Map<string, Tracked>()
  /** PR key → why its ready events are being held. */
  private readonly holds = new Map<string, string>()
  /** The PRs being watched, as last logged. */
  private watching: string | null = null
  private nextPollAt = 0
  private lastPollAt: number | null = null
  private lastSent: { pr: string; at: number } | null = null
  private error: string | null = null
  private running: Promise<void> | null = null

  private readonly orca: OrcaWorkerApi

  constructor(orca: OrcaWorkerApi) {
    this.orca = orca
  }

  /** One pass: sample agent states, poll GitHub when due, then send what is ready. */
  tick(): Promise<void> {
    if (this.running === null) {
      this.running = this.pass().finally(() => {
        this.running = null
      })
    }
    return this.running
  }

  async checkNow(): Promise<string> {
    await this.running
    this.nextPollAt = 0
    await this.tick()
    return this.error === null ? this.idleTooltip() : `PR Feedback: ${this.error}`
  }

  private async pass(): Promise<void> {
    const now = Date.now()
    try {
      const config = await readConfig(this.orca)
      const agents = await listAgents()
      this.observe(agents, now)
      if (now >= this.nextPollAt) {
        this.nextPollAt = now + config.pollSeconds * 1000
        await this.poll(config, now)
        this.lastPollAt = now
      }
      await this.deliver(config, agents, Date.now())
      this.error = null
    } catch (error) {
      this.error = errorMessage(error)
      this.orca.log(`error: ${this.error}`)
    }
    await this.updateStatusBar()
  }

  private observe(agents: Agent[], now: number): void {
    this.spells.observe(agents, now)
    for (const agent of agents) {
      if (agent.kind !== 'chat') {
        continue
      }
      if (agent.state === 'done') {
        this.doneSince.set(agent.sessionId, this.doneSince.get(agent.sessionId) ?? now)
      } else {
        this.doneSince.delete(agent.sessionId)
      }
    }
  }

  private async poll(config: Config, now: number): Promise<void> {
    const [remotes, worktrees, open] = await Promise.all([listRepoRemotes(), listWorktrees(), fetchOpenPullRequests()])
    const worktreeByHead = new Map<string, Worktree>()
    for (const worktree of worktrees) {
      const remote = remotes.get(worktree.repoId)
      if (remote !== undefined) {
        worktreeByHead.set(headKey(remote, worktree.branch), worktree)
      }
    }

    const watched = new Set<string>()
    for (const pr of open) {
      const worktree = worktreeByHead.get(headKey(`github.com/${pr.headRepo}`, pr.headRef))
      if (worktree === undefined) {
        continue
      }
      const key = `${pr.repo}#${pr.number}`
      const snap = await this.withCancelReasons(await fetchSnapshot(pr.repo, pr.number))
      const previous = this.tracked.get(key)?.state ?? (await this.load(key))
      const found = detect(previous, snap, config, now, (at) => this.spells.wasWorking(worktree.id, at, now))
      for (const event of found.queued) {
        this.orca.log(`${key} queued: ${event.title}`)
      }
      for (const skip of found.skipped) {
        this.orca.log(`${key} not sent: ${skip.title} (${skip.reason})`)
      }
      await this.save(key, found.state)
      this.tracked.set(key, { snap, worktree, state: found.state })
      watched.add(key)
    }

    // A PR that merged, closed or lost its worktree; seen again, it starts over from its current state.
    for (const key of this.tracked.keys()) {
      if (!watched.has(key)) {
        this.tracked.delete(key)
      }
    }
    const watching = [...this.tracked].map(([key, entry]) => `${key} in ${entry.worktree.name}`).join(', ')
    if (watching !== this.watching) {
      this.watching = watching
      this.orca.log(`watching ${watching === '' ? 'no PRs' : watching}`)
    }
    for (const storageKey of await this.orca.storage.keys()) {
      if (storageKey.startsWith(STORAGE_PREFIX) && !watched.has(storageKey.slice(STORAGE_PREFIX.length))) {
        await this.orca.storage.delete(storageKey)
      }
    }
  }

  private async withCancelReasons(snap: Snapshot): Promise<Snapshot> {
    const checks = []
    for (const check of snap.checks) {
      if (check.state !== 'cancelled' || check.id === null) {
        checks.push(check)
        continue
      }
      let reason = this.cancelReasons.get(check.id)
      if (reason === undefined) {
        reason = await fetchCancelReason(snap.repo, check.id)
        this.cancelReasons.set(check.id, reason)
      }
      checks.push(applyCancelReason(check, reason))
    }
    return { ...snap, checks }
  }

  private async deliver(config: Config, agents: Agent[], now: number): Promise<void> {
    this.holds.clear()
    for (const [key, entry] of this.tracked) {
      if (entry.state.queue.length === 0) {
        continue
      }
      const { send, wait, dropped } = readiness(entry.state.queue, entry.snap, config, now)
      for (const { event, reason } of dropped) {
        this.orca.log(`${key} dropped: ${event.title} (${reason})`)
      }
      if (send.length === 0) {
        this.holds.set(key, 'settling')
        if (dropped.length > 0) {
          await this.update(key, entry, wait)
        }
        continue
      }
      const target = this.target(agents, entry.worktree, now)
      if (!target.ready) {
        this.holds.set(key, target.reason)
        if (dropped.length > 0) {
          await this.update(key, entry, [...wait, ...send])
        }
        continue
      }
      await sendToChat(target.chat.sessionId, buildPrompt(send, entry.snap, config))
      this.spells.start(entry.worktree.id, now)
      this.doneSince.delete(target.chat.sessionId)
      this.lastSent = { pr: key, at: now }
      this.orca.log(`${key} sent to ${entry.worktree.name}: ${send.map((event) => event.title).join('; ')}`)
      await this.update(key, entry, wait)
    }
  }

  /** The worktree's chat, once it has been done for the idle grace. */
  private target(agents: Agent[], worktree: Worktree, now: number): Target {
    const chat = pickChat(agents, worktree.id)
    if (chat === undefined) {
      return { ready: false, reason: `no chat in ${worktree.name}` }
    }
    if (chat.state !== 'done') {
      return { ready: false, reason: `chat is ${chat.state}` }
    }
    const since = this.doneSince.get(chat.sessionId) ?? now
    if (now - since < IDLE_GRACE_MS) {
      return { ready: false, reason: 'chat just finished' }
    }
    return { ready: true, chat }
  }

  private async update(key: string, entry: Tracked, queue: PrState['queue']): Promise<void> {
    const state = { ...entry.state, queue }
    await this.save(key, state)
    this.tracked.set(key, { ...entry, state })
  }

  private async load(key: string): Promise<PrState> {
    const value = await this.orca.storage.get(STORAGE_PREFIX + key)
    return value === null ? emptyPrState() : PrStateSchema.parse(value)
  }

  private async save(key: string, state: PrState): Promise<void> {
    await this.orca.storage.set(STORAGE_PREFIX + key, state)
  }

  private idleTooltip(): string {
    const polled = this.lastPollAt === null ? 'not polled yet' : `polled ${clock(this.lastPollAt)}`
    const sent = this.lastSent === null ? '' : ` · last sent ${this.lastSent.pr} at ${clock(this.lastSent.at)}`
    return `Watching ${this.tracked.size} PR${this.tracked.size === 1 ? '' : 's'} · ${polled}${sent}`
  }

  private async updateStatusBar(): Promise<void> {
    if (this.error !== null) {
      await this.orca.host.call('statusBar.update', {
        id: 'status',
        text: 'PR feedback',
        icon: 'warning',
        tone: 'danger',
        tooltip: `PR Feedback: ${this.error}`
      })
      return
    }
    const waiting = [...this.tracked].filter(([, entry]) => entry.state.queue.length > 0)
    if (waiting.length === 0) {
      await this.orca.host.call('statusBar.update', {
        id: 'status',
        text: 'PR feedback',
        icon: 'branch',
        tone: 'neutral',
        tooltip: this.idleTooltip()
      })
      return
    }
    const queued = waiting.reduce((total, [, entry]) => total + entry.state.queue.length, 0)
    const lines = waiting.map(
      ([key, entry]) => `${key}: ${entry.state.queue.length} queued, ${this.holds.get(key) ?? 'sending'}`
    )
    await this.orca.host.call('statusBar.update', {
      id: 'status',
      text: `PR feedback · ${queued} queued`,
      icon: 'branch',
      tone: 'accent',
      tooltip: lines.join('\n')
    })
  }
}
