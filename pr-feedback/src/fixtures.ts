import type { Config } from './config.ts'
import type { Check, Comment, Review, Snapshot } from './model.ts'

/** The manifest's defaults, with no settling, so a test sees events ready at once unless it sets the waits. */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    pollSeconds: 60,
    ciSettleSeconds: 0,
    batchSeconds: 0,
    forwardCi: true,
    forwardConflicts: true,
    forwardReviews: true,
    forwardComments: true,
    forwardMerges: true,
    ignoreChecks: [],
    ignoreAuthors: [],
    botReviews: true,
    botComments: false,
    ownComments: 'auto',
    instructionsCi: 'Fix CI.',
    instructionsConflict: 'Merge {base}.',
    instructionsReview: 'Address the review.',
    instructionsComment: 'Answer the comment.',
    instructionsMerge: 'Merged into {base}.',
    ...overrides
  }
}

export function check(name: string, state: Check['state'], overrides: Partial<Check> = {}): Check {
  return {
    id: 100,
    name,
    key: `CI/${name}`,
    state,
    conclusion: state,
    url: `https://github.com/acme/app/actions/runs/9/job/${name}`,
    runId: 9,
    description: null,
    ...overrides
  }
}

export function comment(id: number, author: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id,
    author,
    bot: false,
    association: 'MEMBER',
    body: `comment ${id}`,
    url: `https://github.com/acme/app/pull/7#issuecomment-${id}`,
    at: 1_000,
    ...overrides
  }
}

export function review(id: number, author: string, overrides: Partial<Review> = {}): Review {
  return {
    id,
    author,
    bot: false,
    association: 'MEMBER',
    state: 'COMMENTED',
    body: '',
    url: `https://github.com/acme/app/pull/7#pullrequestreview-${id}`,
    at: 1_000,
    comments: [
      { id: id * 10, path: 'src/app.ts', line: 12, body: 'Rename this.', url: `https://github.com/acme/app/pull/7#discussion_r${id}` }
    ],
    ...overrides
  }
}

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    repo: 'acme/app',
    headRepo: 'acme/app',
    number: 7,
    title: 'Add the thing',
    url: 'https://github.com/acme/app/pull/7',
    state: 'OPEN',
    headRef: 'feature',
    headSha: 'aaaaaaa1111111',
    baseRef: 'main',
    mergeable: 'MERGEABLE',
    mergedBy: null,
    viewer: 'me',
    checks: [],
    comments: [],
    reviews: [],
    ...overrides
  }
}
