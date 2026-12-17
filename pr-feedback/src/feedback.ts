import type { Config } from './config.ts'
import type { CancelReason } from './github.ts'
import type { Check, Comment, FeedbackEvent, PrState, Review, Snapshot } from './model.ts'

/** Humans whose reviews and comments reach the agent, so a stranger on a public repo can't instruct it. */
const TRUSTED_ASSOCIATIONS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

/** Enough to dedupe every CI and conflict event a PR's recent commits can raise. */
const HANDLED_LIMIT = 500

export const REVIEW_VERBS: Record<Review['state'], string> = {
  PENDING: 'started a review',
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'requested changes',
  COMMENTED: 'reviewed',
  DISMISSED: 'review dismissed'
}

/** Something found but not sent, and why; logged so a quiet plugin can be explained. */
export type Skipped = { id: string; title: string; reason: string }

/** Whether an agent in the PR's worktree was working at an epoch-ms time. */
export type WasWorking = (at: number) => boolean

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`)
}

export function watchedChecks(snap: Snapshot, config: Config): Check[] {
  const ignored = config.ignoreChecks.map(globToRegExp)
  return snap.checks.filter((check) => !ignored.some((pattern) => pattern.test(check.name) || pattern.test(check.key)))
}

/** Turns a cancelled check that hit its job timeout into a failure, and notes why others were cancelled. */
export function applyCancelReason(check: Check, reason: CancelReason): Check {
  const description = reason.message === '' ? check.description : reason.message.slice(0, 200)
  if (reason.timedOut) {
    return { ...check, state: 'failure', conclusion: 'timed_out', description }
  }
  return { ...check, description }
}

type Verdict = { send: true } | { send: false; reason: string }

function authorVerdict(
  item: Review | Comment,
  kind: 'review' | 'comment',
  snap: Snapshot,
  config: Config,
  wasWorking: WasWorking
): Verdict {
  if (config.ignoreAuthors.includes(item.author)) {
    return { send: false, reason: 'ignored author' }
  }
  if (item.author === snap.viewer) {
    if (config.ownComments === 'never') {
      return { send: false, reason: 'yours' }
    }
    if (config.ownComments === 'auto' && item.at !== null && wasWorking(item.at)) {
      return { send: false, reason: 'posted while an agent was working, so probably its own' }
    }
    return { send: true }
  }
  if (item.bot) {
    const allowed = kind === 'review' ? config.botReviews : config.botComments
    return allowed ? { send: true } : { send: false, reason: `bot ${kind}` }
  }
  if (!TRUSTED_ASSOCIATIONS.has(item.association)) {
    return { send: false, reason: `author is ${item.association.toLowerCase().replaceAll('_', ' ')}` }
  }
  return { send: true }
}

/** A review with something to act on: not a bare approval, and not a bot's summary. */
function reviewActionable(review: Review): boolean {
  if (review.comments.length > 0 || review.state === 'CHANGES_REQUESTED') {
    return true
  }
  if (review.state === 'APPROVED' || review.bot) {
    return false
  }
  return review.body.trim() !== ''
}

function reviewTitle(review: Review): string {
  const count = review.comments.length
  const suffix = count === 0 ? '' : ` (${count} comment${count === 1 ? '' : 's'})`
  return `${review.author} ${REVIEW_VERBS[review.state]}${suffix}`
}

export type Detected = { state: PrState; queued: FeedbackEvent[]; skipped: Skipped[] }

/**
 * The new events in a snapshot. The first time a PR is seen, its earlier reviews and comments
 * are marked seen without being sent; its failing checks and conflicts still are.
 */
export function detect(state: PrState, snap: Snapshot, config: Config, now: number, wasWorking: WasWorking): Detected {
  const handled = new Set(state.handled)
  const seenReviews = new Set(state.seenReviews)
  const seenComments = new Set(state.seenComments)
  const queued: FeedbackEvent[] = []
  const skipped: Skipped[] = []
  const first = !state.baselined
  const sha = snap.headSha

  function triage(event: FeedbackEvent, verdict: Verdict): void {
    if (verdict.send) {
      queued.push(event)
    } else {
      skipped.push({ id: event.id, title: event.title, reason: verdict.reason })
    }
  }

  if (snap.state === 'OPEN') {
    for (const check of watchedChecks(snap, config)) {
      const id = `ci:${sha}:${check.key}`
      if (check.state !== 'failure' || handled.has(id)) {
        continue
      }
      handled.add(id)
      const event: FeedbackEvent = {
        kind: 'ci',
        id,
        title: `Check failed: ${check.key}`,
        at: now,
        readyAt: now + config.ciSettleSeconds * 1000,
        sha,
        check
      }
      triage(event, config.forwardCi ? { send: true } : { send: false, reason: 'failed checks are off' })
    }
    const conflictId = `conflict:${sha}`
    if (snap.mergeable === 'CONFLICTING' && !handled.has(conflictId)) {
      handled.add(conflictId)
      const event: FeedbackEvent = {
        kind: 'conflict',
        id: conflictId,
        title: `Merge conflict with ${snap.baseRef}`,
        at: now,
        readyAt: now,
        sha
      }
      triage(event, config.forwardConflicts ? { send: true } : { send: false, reason: 'merge conflicts are off' })
    }

    const batchUntil = now + config.batchSeconds * 1000

    for (const review of snap.reviews) {
      // A pending review is a draft; it is seen once submitted.
      if (review.state === 'PENDING' || seenReviews.has(review.id)) {
        continue
      }
      seenReviews.add(review.id)
      if (first) {
        continue
      }
      const event: FeedbackEvent = {
        kind: 'review',
        id: `review:${review.id}`,
        title: reviewTitle(review),
        at: now,
        readyAt: batchUntil,
        review
      }
      if (!reviewActionable(review)) {
        triage(event, { send: false, reason: 'nothing to act on' })
        continue
      }
      const verdict: Verdict = config.forwardReviews
        ? authorVerdict(review, 'review', snap, config, wasWorking)
        : { send: false, reason: 'reviews are off' }
      triage(event, verdict)
    }

    for (const comment of snap.comments) {
      if (seenComments.has(comment.id)) {
        continue
      }
      seenComments.add(comment.id)
      if (first) {
        continue
      }
      const event: FeedbackEvent = {
        kind: 'comment',
        id: `comment:${comment.id}`,
        title: `${comment.author} commented`,
        at: now,
        readyAt: batchUntil,
        comment
      }
      const verdict: Verdict = config.forwardComments
        ? authorVerdict(comment, 'comment', snap, config, wasWorking)
        : { send: false, reason: 'comments are off' }
      triage(event, verdict)
    }
  } else if (snap.state === 'MERGED' && state.baselined) {
    const mergedId = 'merged'
    if (!handled.has(mergedId)) {
      handled.add(mergedId)
      const event: FeedbackEvent = {
        kind: 'merged',
        id: mergedId,
        title: `Merged into ${snap.baseRef}`,
        at: now,
        readyAt: now,
        baseRef: snap.baseRef,
        mergedBy: snap.mergedBy
      }
      triage(event, config.forwardMerges ? { send: true } : { send: false, reason: 'merge events are off' })
    }
  }

  return {
    state: {
      ...(state.worktreeId === undefined ? {} : { worktreeId: state.worktreeId }),
      baselined: true,
      seenReviews: [...seenReviews],
      seenComments: [...seenComments],
      handled: [...handled].slice(-HANDLED_LIMIT),
      queue: [...state.queue, ...queued]
    },
    queued,
    skipped
  }
}

export type Dropped = { event: FeedbackEvent; reason: string }

export type Readiness = {
  /** Ready to go to the agent now. */
  send: FeedbackEvent[]
  /** Still settling; they stay queued. */
  wait: FeedbackEvent[]
  /** Out of date before they were sent. */
  dropped: Dropped[]
}

/** Splits a PR's queue into what goes now, what waits, and what went stale since it was found. */
export function readiness(queue: FeedbackEvent[], snap: Snapshot, config: Config, now: number): Readiness {
  const result: Readiness = { send: [], wait: [], dropped: [] }
  if (snap.state !== 'OPEN') {
    for (const event of queue) {
      if (event.kind === 'merged' && snap.state === 'MERGED') {
        if (config.forwardMerges) {
          result.send.push(event)
        } else {
          result.dropped.push({ event, reason: 'merge events are off' })
        }
      } else {
        result.dropped.push({ event, reason: `PR ${snap.state.toLowerCase()}` })
      }
    }
    return result
  }
  const checks = watchedChecks(snap, config)
  const byKey = new Map(checks.map((check) => [check.key, check]))
  const pendingOnHead = checks.some((check) => check.state === 'pending')
  const superseded = `superseded by ${snap.headSha.slice(0, 7)}`

  for (const event of queue) {
    switch (event.kind) {
      case 'ci': {
        if (event.sha !== snap.headSha) {
          result.dropped.push({ event, reason: superseded })
        } else if (byKey.get(event.check.key)?.state !== 'failure') {
          result.dropped.push({ event, reason: 'check no longer failing' })
        } else if (now >= event.readyAt || !pendingOnHead) {
          result.send.push(event)
        } else {
          result.wait.push(event)
        }
        break
      }
      case 'conflict': {
        if (event.sha !== snap.headSha) {
          result.dropped.push({ event, reason: superseded })
        } else if (snap.mergeable === 'MERGEABLE') {
          result.dropped.push({ event, reason: 'conflict resolved' })
        } else {
          result.send.push(event)
        }
        break
      }
      case 'review':
      case 'comment': {
        if (now >= event.readyAt) {
          result.send.push(event)
        } else {
          result.wait.push(event)
        }
        break
      }
      case 'merged': {
        result.dropped.push({ event, reason: 'PR reopened' })
        break
      }
      default: {
        const unreachable: never = event
        throw new Error(`Unknown event ${JSON.stringify(unreachable)}`)
      }
    }
  }
  return result
}
