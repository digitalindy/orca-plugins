import { z } from 'zod'

export const CheckStateSchema = z.enum(['pending', 'failure', 'success', 'cancelled', 'skipped'])
export type CheckState = z.infer<typeof CheckStateSchema>

/** One check run or commit status on the PR's head commit. */
export const CheckSchema = z.object({
  /** The check run's id; a commit status has none. */
  id: z.number().int().nullable(),
  name: z.string(),
  /** `Workflow/Check` for an Actions job, else the name. */
  key: z.string(),
  state: CheckStateSchema,
  /** GitHub's own word for how it ended, lower case: `failure`, `timed_out`, `cancelled`. */
  conclusion: z.string(),
  url: z.string().nullable(),
  /** The Actions workflow run, for `gh run view`. */
  runId: z.number().int().nullable(),
  description: z.string().nullable()
})
export type Check = z.infer<typeof CheckSchema>

export const AuthorAssociationSchema = z.enum([
  'COLLABORATOR',
  'CONTRIBUTOR',
  'FIRST_TIMER',
  'FIRST_TIME_CONTRIBUTOR',
  'MANNEQUIN',
  'MEMBER',
  'NONE',
  'OWNER'
])
export type AuthorAssociation = z.infer<typeof AuthorAssociationSchema>

export const CommentSchema = z.object({
  id: z.number().int(),
  author: z.string(),
  bot: z.boolean(),
  association: AuthorAssociationSchema,
  body: z.string(),
  url: z.string(),
  /** Epoch ms. */
  at: z.number()
})
export type Comment = z.infer<typeof CommentSchema>

export const ReviewStateSchema = z.enum(['PENDING', 'COMMENTED', 'APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'])

export const ReviewSchema = z.object({
  id: z.number().int(),
  author: z.string(),
  bot: z.boolean(),
  association: AuthorAssociationSchema,
  state: ReviewStateSchema,
  body: z.string(),
  url: z.string(),
  /** Epoch ms; null while the review is a pending draft. */
  at: z.number().nullable(),
  comments: z.array(
    z.object({
      id: z.number().int(),
      path: z.string(),
      line: z.number().int().nullable(),
      body: z.string(),
      url: z.string()
    })
  )
})
export type Review = z.infer<typeof ReviewSchema>

/** A pull request as one poll saw it. */
export type Snapshot = {
  /** `owner/name` of the base repository. */
  repo: string
  /** `owner/name` of the repository its branch is in; falls back to `repo` if a fork was deleted. */
  headRepo: string
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  headRef: string
  headSha: string
  baseRef: string
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergedBy: string | null
  /** The gh login, which the agents post as too. */
  viewer: string
  checks: Check[]
  comments: Comment[]
  reviews: Review[]
}

const EventBaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Epoch ms it was found. */
  at: z.number(),
  /** Epoch ms before which it waits for others to batch with it. */
  readyAt: z.number()
})

/** Something on a PR the agent is told about. */
export const FeedbackEventSchema = z.discriminatedUnion('kind', [
  EventBaseSchema.extend({ kind: z.literal('ci'), sha: z.string(), check: CheckSchema }),
  EventBaseSchema.extend({ kind: z.literal('conflict'), sha: z.string() }),
  EventBaseSchema.extend({ kind: z.literal('review'), review: ReviewSchema }),
  EventBaseSchema.extend({ kind: z.literal('comment'), comment: CommentSchema }),
  EventBaseSchema.extend({ kind: z.literal('merged'), baseRef: z.string(), mergedBy: z.string().nullable() })
])
export type FeedbackEvent = z.infer<typeof FeedbackEventSchema>

/** What the plugin keeps per PR, in its storage. */
export const PrStateSchema = z.object({
  /** False until the first poll, which marks earlier reviews and comments seen without sending them. */
  baselined: z.boolean(),
  seenReviews: z.array(z.number().int()),
  seenComments: z.array(z.number().int()),
  /** Ids of every CI, conflict and merge event ever found, so each is found once. */
  handled: z.array(z.string()),
  queue: z.array(FeedbackEventSchema),
  /** Worktree that tracked this PR, so a merge still knows its worktree if the PR leaves open search. */
  worktreeId: z.string().optional()
})
export type PrState = z.infer<typeof PrStateSchema>

export function emptyPrState(): PrState {
  return { baselined: false, seenReviews: [], seenComments: [], handled: [], queue: [] }
}
