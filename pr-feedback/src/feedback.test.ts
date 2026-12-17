import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { applyCancelReason, detect, readiness, type WasWorking } from './feedback.ts'
import { check, comment, review, snapshot, testConfig } from './fixtures.ts'
import { emptyPrState, type PrState } from './model.ts'

const notWorking = (): boolean => false

/** A PR state after its first poll, so later reviews and comments count as new. */
function baselined(): PrState {
  return { ...emptyPrState(), baselined: true }
}

describe('failed checks', () => {
  test('are found once per commit, and again on a new commit', () => {
    const config = testConfig()
    const failing = snapshot({ checks: [check('test', 'failure')] })
    const first = detect(baselined(), failing, config, 0, notWorking)
    assert.equal(first.queued.length, 1)
    assert.equal(detect(first.state, failing, config, 1, notWorking).queued.length, 0)
    const pushed = snapshot({ headSha: 'bbbbbbb2222222', checks: [check('test', 'failure')] })
    assert.equal(detect(first.state, pushed, config, 2, notWorking).queued.length, 1)
  })

  test('wait for other checks until settled, or until nothing else is running', () => {
    const config = testConfig({ ciSettleSeconds: 60 })
    const running = snapshot({ checks: [check('test', 'failure'), check('lint', 'pending')] })
    const { state } = detect(baselined(), running, config, 0, notWorking)
    assert.equal(readiness(state.queue, running, config, 30_000).wait.length, 1)
    assert.equal(readiness(state.queue, running, config, 60_000).send.length, 1)
    const finished = snapshot({ checks: [check('test', 'failure'), check('lint', 'success')] })
    assert.equal(readiness(state.queue, finished, config, 1_000).send.length, 1)
  })

  test('are dropped once the agent has pushed or a re-run passed', () => {
    const config = testConfig({ ciSettleSeconds: 60 })
    const failing = snapshot({ checks: [check('test', 'failure'), check('lint', 'pending')] })
    const { state } = detect(baselined(), failing, config, 0, notWorking)
    const pushed = readiness(state.queue, snapshot({ headSha: 'bbbbbbb2222222' }), config, 0)
    assert.deepEqual(
      pushed.dropped.map((drop) => drop.reason),
      ['superseded by bbbbbbb']
    )
    const rerun = readiness(state.queue, snapshot({ checks: [check('test', 'success')] }), config, 0)
    assert.deepEqual(
      rerun.dropped.map((drop) => drop.reason),
      ['check no longer failing']
    )
  })

  test('skip ignored checks, by name or Workflow/Check', () => {
    const config = testConfig({ ignoreChecks: ['Slack *', 'CI/lint'] })
    const snap = snapshot({ checks: [check('Slack Post', 'failure'), check('lint', 'failure'), check('test', 'failure')] })
    const { queued } = detect(baselined(), snap, config, 0, notWorking)
    assert.deepEqual(
      queued.map((event) => event.title),
      ['Check failed: CI/test']
    )
  })

  test('a cancelled job counts as failed only when it hit its timeout', () => {
    const cancelled = check('build', 'cancelled')
    const timedOut = applyCancelReason(cancelled, {
      timedOut: true,
      message: 'The job has exceeded the maximum execution time of 30m0s'
    })
    assert.equal(timedOut.state, 'failure')
    assert.equal(timedOut.conclusion, 'timed_out')
    const superseded = applyCancelReason(cancelled, { timedOut: false, message: '' })
    assert.equal(superseded.state, 'cancelled')
    const { queued } = detect(baselined(), snapshot({ checks: [superseded] }), testConfig(), 0, notWorking)
    assert.equal(queued.length, 0)
  })
})

test('a merge conflict is sent once per commit and dropped when resolved', () => {
  const config = testConfig()
  const conflicted = snapshot({ mergeable: 'CONFLICTING' })
  const first = detect(baselined(), conflicted, config, 0, notWorking)
  assert.deepEqual(
    first.queued.map((event) => event.title),
    ['Merge conflict with main']
  )
  assert.equal(detect(first.state, conflicted, config, 1, notWorking).queued.length, 0)
  const resolved = readiness(first.state.queue, snapshot(), config, 1)
  assert.deepEqual(
    resolved.dropped.map((drop) => drop.reason),
    ['conflict resolved']
  )
})

test('the first poll sends failing checks but not earlier reviews and comments', () => {
  const snap = snapshot({
    checks: [check('test', 'failure')],
    reviews: [review(1, 'dana')],
    comments: [comment(2, 'dana')]
  })
  const first = detect(emptyPrState(), snap, testConfig(), 0, notWorking)
  assert.deepEqual(
    first.queued.map((event) => event.kind),
    ['ci']
  )
  const later = snapshot({ ...snap, comments: [comment(2, 'dana'), comment(3, 'dana')] })
  assert.deepEqual(
    detect(first.state, later, testConfig(), 1, notWorking).queued.map((event) => event.id),
    ['comment:3']
  )
})

describe('reviews and comments', () => {
  function found(snap: ReturnType<typeof snapshot>, config = testConfig(), wasWorking: WasWorking = notWorking) {
    const { queued, skipped } = detect(baselined(), snap, config, 0, wasWorking)
    return {
      queued: queued.map((event) => event.id),
      skipped: skipped.map((skip) => `${skip.id}: ${skip.reason}`)
    }
  }

  test('a review with inline comments is sent; a bare approval and a bot summary are not', () => {
    const result = found(
      snapshot({
        reviews: [
          review(1, 'dana'),
          review(2, 'sam', { state: 'APPROVED', comments: [] }),
          review(3, 'copilot', { bot: true, association: 'NONE', body: 'Looks fine overall.', comments: [] })
        ]
      })
    )
    assert.deepEqual(result.queued, ['review:1'])
    assert.deepEqual(result.skipped, ['review:2: nothing to act on', 'review:3: nothing to act on'])
  })

  test("a bot's review with inline comments is sent, its comments are not", () => {
    const result = found(
      snapshot({
        reviews: [review(1, 'truey', { bot: true, association: 'NONE' })],
        comments: [comment(2, 'github-actions', { bot: true, association: 'NONE' })]
      })
    )
    assert.deepEqual(result.queued, ['review:1'])
    assert.deepEqual(result.skipped, ['comment:2: bot comment'])
  })

  test('a stranger or an ignored author does not reach the agent', () => {
    const result = found(
      snapshot({ comments: [comment(1, 'drive-by', { association: 'CONTRIBUTOR' }), comment(2, 'noisy')] }),
      testConfig({ ignoreAuthors: ['noisy'] })
    )
    assert.deepEqual(result.queued, [])
    assert.deepEqual(result.skipped, ['comment:1: author is contributor', 'comment:2: ignored author'])
  })

  test('your own comment is sent unless an agent was working when you posted it', () => {
    const snap = snapshot({ comments: [comment(1, 'me', { at: 5_000 }), comment(2, 'me', { at: 9_000 })] })
    const result = found(snap, testConfig(), (at) => at >= 8_000)
    assert.deepEqual(result.queued, ['comment:1'])
    assert.deepEqual(result.skipped, ['comment:2: posted while an agent was working, so probably its own'])
    assert.deepEqual(found(snap, testConfig({ ownComments: 'never' })).queued, [])
  })

  test('a pending review is not seen until it is submitted', () => {
    const draft = snapshot({ reviews: [review(1, 'dana', { state: 'PENDING', at: null })] })
    const first = detect(baselined(), draft, testConfig(), 0, notWorking)
    assert.equal(first.queued.length + first.skipped.length, 0)
    const submitted = snapshot({ reviews: [review(1, 'dana')] })
    assert.deepEqual(
      detect(first.state, submitted, testConfig(), 1, notWorking).queued.map((event) => event.id),
      ['review:1']
    )
  })

  test('wait for others to batch with them', () => {
    const config = testConfig({ batchSeconds: 15 })
    const { state } = detect(baselined(), snapshot({ comments: [comment(1, 'dana')] }), config, 0, notWorking)
    assert.equal(readiness(state.queue, snapshot(), config, 10_000).wait.length, 1)
    assert.equal(readiness(state.queue, snapshot(), config, 15_000).send.length, 1)
  })
})

test('a merged PR drops stale queued items and sends a merge event once when enabled', () => {
  const { state } = detect(baselined(), snapshot({ comments: [comment(1, 'dana')] }), testConfig(), 0, notWorking)
  const merged = snapshot({ state: 'MERGED', mergedBy: 'dana' })
  const found = detect(state, merged, testConfig(), 1, notWorking)
  assert.deepEqual(
    found.queued.map((event) => event.kind),
    ['merged']
  )
  assert.equal(detect(found.state, merged, testConfig(), 2, notWorking).queued.length, 0)

  const ready = readiness(found.state.queue, merged, testConfig(), 2)
  assert.deepEqual(
    ready.send.map((event) => event.kind),
    ['merged']
  )
  assert.deepEqual(
    ready.dropped.map((drop) => drop.reason),
    ['PR merged']
  )

  const disabled = detect(state, merged, testConfig({ forwardMerges: false }), 1, notWorking)
  assert.equal(disabled.queued.length, 0)
  assert.deepEqual(
    disabled.skipped.map((skip) => skip.reason),
    ['merge events are off']
  )
  assert.equal(detect(emptyPrState(), merged, testConfig(), 1, notWorking).queued.length, 0)
})
