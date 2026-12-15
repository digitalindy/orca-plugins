import { execFile } from 'node:child_process'

/** execFile has no timeout of its own, and one hung `gh` would stall every later poll. */
const TIMEOUT_MS = 60_000

/** Runs a command and resolves with its stdout; rejects with what it printed when it fails. */
export function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const output = stderr.trim() || stdout.trim() || error.message
        reject(new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${output}`))
        return
      }
      resolve(stdout)
    })
  })
}
