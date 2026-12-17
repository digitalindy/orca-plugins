import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import { parseUsage } from './providers.ts'
import type { Usage } from './protocol.ts'

const run = promisify(execFile)

// Orca exposes its rate-limit snapshot through the CLI, not the plugin host API.
// Never forward the command's raw output, stderr or account metadata to the frame.
export async function readUsage(signal?: AbortSignal): Promise<Usage> {
  const cli = process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca')
  try {
    const { stdout } = await run(cli, ['account', 'list', '--json'], {
      timeout: 12_000,
      maxBuffer: 4 * 1024 * 1024,
      signal
    })
    return parseUsage(JSON.parse(stdout))
  } catch {
    throw new Error('Could not read limits from the Orca CLI.')
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('usage.read', (_input, { signal }) => readUsage(signal))
}
