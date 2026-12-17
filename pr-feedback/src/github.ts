import { z } from 'zod'
import { AuthorAssociationSchema, ReviewStateSchema } from './model.ts'
import type { Check, CheckState, Comment, Review, Snapshot } from './model.ts'
import { run } from './run.ts'

/** An open PR of yours, as the search lists it. */
export type OpenPullRequest = {
  /** `owner/name` of the base repository, where the PR lives. */
  repo: string
  /** `owner/name` of the repository its branch is in; differs from `repo` for a fork. */
  headRepo: string
  number: number
  headRef: string
}

const OPEN_PRS_QUERY = `
query {
  search(query: "is:pr is:open author:@me archived:false", type: ISSUE, first: 50) {
    nodes { ... on PullRequest {
      number headRefName
      headRepository { nameWithOwner }
      repository { nameWithOwner }
    } }
  }
}`

const OpenPullRequestsSchema = z.object({
  data: z.object({
    search: z.object({
      nodes: z.array(
        z.object({
          number: z.number().int(),
          headRefName: z.string(),
          /** Null once a fork's head repository is deleted. */
          headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
          repository: z.object({ nameWithOwner: z.string() })
        })
      )
    })
  })
})

export async function fetchOpenPullRequests(): Promise<OpenPullRequest[]> {
  const out = await run('gh', ['api', 'graphql', '-f', `query=${OPEN_PRS_QUERY}`])
  const nodes = OpenPullRequestsSchema.parse(JSON.parse(out)).data.search.nodes
  return nodes.flatMap((node) =>
    node.headRepository === null
      ? []
      : [
          {
            repo: node.repository.nameWithOwner,
            headRepo: node.headRepository.nameWithOwner,
            number: node.number,
            headRef: node.headRefName
          }
        ]
  )
}

const PR_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title url state headRefName headRefOid baseRefName mergeable
      headRepository { nameWithOwner }
      mergedBy { login }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun {
          databaseId name status conclusion detailsUrl
          checkSuite { app { name } workflowRun { databaseId workflow { name } } }
        }
        ... on StatusContext { context state targetUrl description }
      } } } } } }
      comments(last: 50) { nodes {
        databaseId body url createdAt authorAssociation author { login __typename }
      } }
      reviews(last: 50) { nodes {
        databaseId state body url submittedAt authorAssociation author { login __typename }
        comments(first: 50) { nodes { databaseId path line originalLine body url } }
      } }
    }
  }
}`

/** Null for a deleted account, which GitHub shows as ghost. */
const AuthorSchema = z.object({ login: z.string(), __typename: z.string() }).nullable()

const CheckRunSchema = z.object({
  __typename: z.literal('CheckRun'),
  databaseId: z.number().int(),
  name: z.string(),
  status: z.enum(['REQUESTED', 'QUEUED', 'IN_PROGRESS', 'COMPLETED', 'WAITING', 'PENDING']),
  conclusion: z
    .enum([
      'ACTION_REQUIRED',
      'TIMED_OUT',
      'CANCELLED',
      'FAILURE',
      'SUCCESS',
      'NEUTRAL',
      'SKIPPED',
      'STARTUP_FAILURE',
      'STALE'
    ])
    .nullable(),
  detailsUrl: z.string().nullable(),
  checkSuite: z.object({
    app: z.object({ name: z.string() }).nullable(),
    workflowRun: z
      .object({ databaseId: z.number().int(), workflow: z.object({ name: z.string() }) })
      .nullable()
  })
})

const StatusContextSchema = z.object({
  __typename: z.literal('StatusContext'),
  context: z.string(),
  state: z.enum(['ERROR', 'EXPECTED', 'FAILURE', 'PENDING', 'SUCCESS']),
  targetUrl: z.string().nullable(),
  description: z.string().nullable()
})

const PullRequestSchema = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
    repository: z.object({
      pullRequest: z.object({
        number: z.number().int(),
        title: z.string(),
        url: z.string(),
        state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
        headRefName: z.string(),
        headRefOid: z.string(),
        baseRefName: z.string(),
        mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
        headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
        mergedBy: z.object({ login: z.string() }).nullable(),
        commits: z.object({
          nodes: z.array(
            z.object({
              commit: z.object({
                statusCheckRollup: z
                  .object({
                    contexts: z.object({
                      nodes: z.array(z.discriminatedUnion('__typename', [CheckRunSchema, StatusContextSchema]))
                    })
                  })
                  .nullable()
              })
            })
          )
        }),
        comments: z.object({
          nodes: z.array(
            z.object({
              databaseId: z.number().int(),
              body: z.string(),
              url: z.string(),
              createdAt: z.string(),
              authorAssociation: AuthorAssociationSchema,
              author: AuthorSchema
            })
          )
        }),
        reviews: z.object({
          nodes: z.array(
            z.object({
              databaseId: z.number().int(),
              state: ReviewStateSchema,
              body: z.string(),
              url: z.string(),
              submittedAt: z.string().nullable(),
              authorAssociation: AuthorAssociationSchema,
              author: AuthorSchema,
              comments: z.object({
                nodes: z.array(
                  z.object({
                    databaseId: z.number().int(),
                    path: z.string(),
                    line: z.number().int().nullable(),
                    originalLine: z.number().int().nullable(),
                    body: z.string(),
                    url: z.string()
                  })
                )
              })
            })
          )
        })
      })
    })
  })
})

type CheckRunNode = z.infer<typeof CheckRunSchema>
type StatusContextNode = z.infer<typeof StatusContextSchema>
type AuthorNode = z.infer<typeof AuthorSchema>

const FAILED_CONCLUSIONS: ReadonlySet<CheckRunNode['conclusion']> = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'])

function checkRunState(node: CheckRunNode): CheckState {
  if (node.status !== 'COMPLETED') {
    return 'pending'
  }
  if (FAILED_CONCLUSIONS.has(node.conclusion)) {
    return 'failure'
  }
  if (node.conclusion === 'SUCCESS') {
    return 'success'
  }
  if (node.conclusion === 'CANCELLED') {
    return 'cancelled'
  }
  return 'skipped'
}

const STATUS_CONTEXT_STATES: Record<StatusContextNode['state'], CheckState> = {
  ERROR: 'failure',
  FAILURE: 'failure',
  SUCCESS: 'success',
  PENDING: 'pending',
  EXPECTED: 'pending'
}

function checkFromRun(node: CheckRunNode): Check {
  const group = node.checkSuite.workflowRun?.workflow.name ?? node.checkSuite.app?.name ?? ''
  return {
    id: node.databaseId,
    name: node.name,
    key: group === '' ? node.name : `${group}/${node.name}`,
    state: checkRunState(node),
    conclusion: (node.conclusion ?? node.status).toLowerCase(),
    url: node.detailsUrl,
    runId: node.checkSuite.workflowRun?.databaseId ?? null,
    description: null
  }
}

function checkFromStatus(node: StatusContextNode): Check {
  return {
    id: null,
    name: node.context,
    key: node.context,
    state: STATUS_CONTEXT_STATES[node.state],
    conclusion: node.state.toLowerCase(),
    url: node.targetUrl,
    runId: null,
    description: node.description
  }
}

/** A re-run adds a check run under the same name; only the newest counts. */
function newestPerKey(checks: Check[]): Check[] {
  const newest = new Map<string, Check>()
  for (const check of checks) {
    const held = newest.get(check.key)
    if (held === undefined || (check.id ?? 0) > (held.id ?? 0)) {
      newest.set(check.key, check)
    }
  }
  return [...newest.values()]
}

function authorOf(node: AuthorNode): { author: string; bot: boolean } {
  if (node === null) {
    return { author: 'ghost', bot: false }
  }
  return { author: node.login, bot: node.__typename === 'Bot' }
}

function splitRepo(repo: string): { owner: string; name: string } {
  const [owner, name, ...rest] = repo.split('/')
  if (owner === undefined || name === undefined || rest.length > 0) {
    throw new Error(`Not an owner/name repository: ${repo}`)
  }
  return { owner, name }
}

export async function fetchSnapshot(repo: string, number: number): Promise<Snapshot> {
  const { owner, name } = splitRepo(repo)
  const out = await run('gh', [
    'api',
    'graphql',
    '-f',
    `query=${PR_QUERY}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    `number=${number}`
  ])
  const { viewer, repository } = PullRequestSchema.parse(JSON.parse(out)).data
  const pr = repository.pullRequest
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []
  const checks = contexts.map((node) => (node.__typename === 'CheckRun' ? checkFromRun(node) : checkFromStatus(node)))
  const comments: Comment[] = pr.comments.nodes.map((node) => ({
    id: node.databaseId,
    ...authorOf(node.author),
    association: node.authorAssociation,
    body: node.body,
    url: node.url,
    at: Date.parse(node.createdAt)
  }))
  const reviews: Review[] = pr.reviews.nodes.map((node) => ({
    id: node.databaseId,
    ...authorOf(node.author),
    association: node.authorAssociation,
    state: node.state,
    body: node.body,
    url: node.url,
    at: node.submittedAt === null ? null : Date.parse(node.submittedAt),
    comments: node.comments.nodes.map((comment) => ({
      id: comment.databaseId,
      path: comment.path,
      line: comment.line ?? comment.originalLine,
      body: comment.body,
      url: comment.url
    }))
  }))
  return {
    repo,
    headRepo: pr.headRepository?.nameWithOwner ?? repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    headRef: pr.headRefName,
    headSha: pr.headRefOid,
    baseRef: pr.baseRefName,
    mergeable: pr.mergeable,
    mergedBy: pr.mergedBy?.login ?? null,
    viewer: viewer.login,
    checks: newestPerKey(checks),
    comments,
    reviews
  }
}

export type CancelReason = { timedOut: boolean; message: string }

const AnnotationsSchema = z.array(z.object({ message: z.string().nullable() }))

const TIMEOUT_PATTERN = /exceeded the maximum execution time/i
const PLAIN_CANCEL = 'The operation was canceled.'

/**
 * Why a check run was cancelled. GitHub Actions reports a job that hit its `timeout-minutes`
 * as cancelled, not timed out; only its annotation tells the two apart.
 */
export async function fetchCancelReason(repo: string, checkId: number): Promise<CancelReason> {
  const out = await run('gh', ['api', `repos/${repo}/check-runs/${checkId}/annotations`])
  const messages = AnnotationsSchema.parse(JSON.parse(out)).map((note) => note.message ?? '')
  const timeout = messages.find((message) => TIMEOUT_PATTERN.test(message))
  if (timeout !== undefined) {
    return { timedOut: true, message: timeout }
  }
  const other = messages.find((message) => message !== '' && message !== PLAIN_CANCEL)
  return { timedOut: false, message: other ?? '' }
}
