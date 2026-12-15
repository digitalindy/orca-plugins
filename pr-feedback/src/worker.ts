import type { OrcaWorkerApi } from 'orca/worker'
import { Watcher } from './Watcher.ts'

/** Agent states are sampled this often; GitHub is polled on its own, slower, schedule. */
const TICK_MS = 10_000

let timer: ReturnType<typeof setInterval> | undefined

// The status bar item is what keeps this worker running: Orca stops an idle worker without one.
export default function activate(orca: OrcaWorkerApi): void {
  const watcher = new Watcher(orca)
  const tick = (): void => {
    watcher.tick().catch((error: unknown) => orca.log(`status bar update failed: ${String(error)}`))
  }
  orca.commands.register('check-now', () => watcher.checkNow())
  timer = setInterval(tick, TICK_MS)
  tick()
}

export function deactivate(): void {
  clearInterval(timer)
}
