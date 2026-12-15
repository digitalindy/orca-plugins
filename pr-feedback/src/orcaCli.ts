import { z } from 'zod'
import { run } from './run.ts'

// Orca's host API has no way to list chats or message one, so the worker uses the `orca` CLI,
// which reaches the running app. Its JSON is parsed here and nowhere else.

function parseResult<T>(stdout: string, schema: z.ZodType<T>): T {
  return z.object({ ok: z.literal(true), result: schema }).parse(JSON.parse(stdout)).result
}

const ReposSchema = z.object({
  repos: z.array(
    z.object({
      id: z.string(),
      /** Absent for a folder that isn't a Git repository, or one with no remote. */
      gitRemoteIdentity: z.object({ canonicalKey: z.string() }).nullish()
    })
  )
})

/** Each repo id with its remote, as `github.com/owner/name`. */
export async function listRepoRemotes(): Promise<Map<string, string>> {
  const { repos } = parseResult(await run('orca', ['repo', 'list', '--json']), ReposSchema)
  const remotes = new Map<string, string>()
  for (const repo of repos) {
    if (repo.gitRemoteIdentity) {
      remotes.set(repo.id, repo.gitRemoteIdentity.canonicalKey)
    }
  }
  return remotes
}

const WorktreesSchema = z.object({
  truncated: z.boolean(),
  worktrees: z.array(
    z.object({
      id: z.string(),
      repoId: z.string(),
      displayName: z.string(),
      /** `refs/heads/<name>`; null on a detached HEAD. */
      branch: z.string().nullable(),
      isArchived: z.boolean()
    })
  )
})

export type Worktree = { id: string; repoId: string; name: string; branch: string }

export async function listWorktrees(): Promise<Worktree[]> {
  const result = parseResult(await run('orca', ['worktree', 'list', '--limit', '10000', '--json']), WorktreesSchema)
  if (result.truncated) {
    throw new Error('orca worktree list was truncated at 10000 worktrees')
  }
  return result.worktrees.flatMap((worktree) =>
    worktree.isArchived || worktree.branch === null
      ? []
      : [
          {
            id: worktree.id,
            repoId: worktree.repoId,
            name: worktree.displayName,
            branch: worktree.branch.replace(/^refs\/heads\//, '')
          }
        ]
  )
}

export const AgentStateSchema = z.enum(['working', 'blocked', 'waiting', 'done'])
export type AgentState = z.infer<typeof AgentStateSchema>

const AgentsSchema = z.object({
  agents: z.array(
    z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('chat'),
        orcaSessionId: z.string(),
        state: AgentStateSchema,
        /** Absent for a chat in a folder workspace. */
        worktreeId: z.string().nullish(),
        updatedAt: z.number()
      }),
      // Terminal agents get no messages from this plugin; only their activity counts.
      z.object({ kind: z.literal('terminal'), state: AgentStateSchema, worktreeId: z.string().nullish() })
    ])
  )
})

export type Agent =
  | { kind: 'chat'; sessionId: string; state: AgentState; worktreeId: string; updatedAt: number }
  | { kind: 'terminal'; state: AgentState; worktreeId: string }

/** The agents in this host's worktrees. */
export async function listAgents(): Promise<Agent[]> {
  const { agents } = parseResult(await run('orca', ['agent', 'list', '--json']), AgentsSchema)
  return agents.flatMap((agent): Agent[] => {
    if (agent.worktreeId === null || agent.worktreeId === undefined) {
      return []
    }
    if (agent.kind === 'terminal') {
      return [{ kind: 'terminal', state: agent.state, worktreeId: agent.worktreeId }]
    }
    return [
      {
        kind: 'chat',
        sessionId: agent.orcaSessionId,
        state: agent.state,
        worktreeId: agent.worktreeId,
        updatedAt: agent.updatedAt
      }
    ]
  })
}

/** Sends a message to a chat agent; a busy chat queues it behind its current turn. */
export async function sendToChat(sessionId: string, text: string): Promise<void> {
  const stdout = await run('orca', ['agent', 'send', '--id', `orca_session_id:${sessionId}`, '--text', text, '--json'])
  parseResult(stdout, z.unknown())
}
