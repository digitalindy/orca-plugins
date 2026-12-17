import { readFileSync } from 'node:fs'
import Handlebars from 'handlebars'
import type { Config } from './config.ts'
import { REVIEW_VERBS } from './feedback.ts'
import type { Check, FeedbackEvent, Snapshot } from './model.ts'

const MAX_PROMPT_CHARS = 8000
const MAX_BODY_CHARS = 1500

// Resolved from the plugin root, so it is found both from `src/` and from the bundle in `dist/`.
const render = Handlebars.compile(readFileSync(new URL('../src/prompt.hbs', import.meta.url), 'utf8'), {
  noEscape: true,
  strict: true
})

/** Control and bidi characters, so GitHub text can't hide or reorder what the agent reads. */
const CONTROL_CHARACTERS = /[\x00-\x08\x0b-\x1f\x7f\u0080-\u009f​-‏‪-‮⁦-⁩]/g

function clean(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(CONTROL_CHARACTERS, '')
}

/** A GitHub body as the lines to quote, cut to a length with a pointer to the rest. */
function quoteLines(text: string): string[] {
  let body = clean(text).trim()
  if (body === '') {
    return []
  }
  if (body.length > MAX_BODY_CHARS) {
    body = `${body.slice(0, MAX_BODY_CHARS).trimEnd()} …[cut; full text at the link]`
  }
  return body.split('\n')
}

function ciSection(events: Extract<FeedbackEvent, { kind: 'ci' }>[], config: Config) {
  const [first] = events
  if (first === undefined) {
    return null
  }
  const checks = events.map((event) => event.check)
  const timedOut = checks.filter((check) => check.conclusion === 'timed_out' && check.runId !== null && check.id !== null)
  const runIds = [...new Set(checks.filter((check) => !timedOut.includes(check)).map((check) => check.runId))].filter(
    (runId) => runId !== null
  )
  return {
    shortSha: first.sha.slice(0, 7),
    checks: checks.map((check: Check) => ({
      key: check.key,
      conclusion: check.conclusion,
      description: check.description === null ? '' : clean(check.description),
      url: check.url ?? ''
    })),
    runIds,
    timedOut: timedOut.map((check) => ({ name: check.name, id: check.id })),
    instructions: config.instructionsCi
  }
}

/** The one message an agent gets for a batch of events on a PR. */
export function buildPrompt(events: FeedbackEvent[], snap: Snapshot, config: Config): string {
  const ci = events.filter((event) => event.kind === 'ci')
  const conflict = events.some((event) => event.kind === 'conflict')
  const merged = events.find((event) => event.kind === 'merged')
  const reviews = events.flatMap((event) => (event.kind === 'review' ? [event.review] : []))
  const comments = events.flatMap((event) => (event.kind === 'comment' ? [event.comment] : []))

  const text = render({
    repo: snap.repo,
    number: snap.number,
    title: clean(snap.title),
    headRef: snap.headRef,
    shortSha: snap.headSha.slice(0, 7),
    url: snap.url,
    ci: ciSection(ci, config),
    conflict: conflict
      ? { base: snap.baseRef, instructions: config.instructionsConflict.replaceAll('{base}', snap.baseRef) }
      : null,
    merged: merged
      ? {
          base: merged.baseRef,
          by: merged.mergedBy ?? '',
          instructions: config.instructionsMerge.replaceAll('{base}', merged.baseRef)
        }
      : null,
    reviews: reviews.map((review) => ({
      author: review.author,
      verb: REVIEW_VERBS[review.state],
      url: review.url,
      body: quoteLines(review.body),
      comments: review.comments.map((comment) => ({
        where: comment.line === null ? comment.path : `${comment.path}:${comment.line}`,
        url: comment.url,
        body: quoteLines(comment.body)
      }))
    })),
    reviewInstructions: reviews.length > 0 ? config.instructionsReview : '',
    comments: comments.map((comment) => ({
      author: comment.author,
      url: comment.url,
      body: quoteLines(comment.body)
    })),
    commentInstructions: comments.length > 0 ? config.instructionsComment : ''
  }).trimEnd()

  if (text.length <= MAX_PROMPT_CHARS) {
    return text
  }
  const tail = `\n…[message cut; read the rest on the PR: ${snap.url}]\n</pr-feedback>`
  return text.slice(0, MAX_PROMPT_CHARS - tail.length).trimEnd() + tail
}
