# Usage++ for Orca

Open **Usage++** with the gauge icon in the right sidebar. **Providers** stacks
the limits Orca reports for each provider, including model groups and additional
account snapshots. Select a provider to collapse it. Select a limit to see how
much quota remains and how long it might last.

**Resets** shows an analog 12-hour clock at the top for upcoming sub-day session
resets (such as `5h session`), with an arc from the current time to the next
reset. Below it, the calendar circles today in teal and shows one icon per
provider on each upcoming daily or multi-day reset date in local time. Select a
marked date to see its exact times and limits. Select it again or choose **All
resets** for the full list. Use the arrows to browse months and **Today** to
return to the current month.

The calendar uses the next reset reported for each limit. Limits that reset
together for one provider share a row. Limits without an upcoming timestamp
appear below the schedule.

## Reading the bars

The bar shows quota used. The tick marks the fraction of the window that has
elapsed. For example, halfway through a five-hour session, the tick is at
50%. If you have used 65%, the striped section shows the 15 percentage points
over an even pace. The countdown measures time until reset.

The optional estimate uses the average since the window started. At 65% used
after 150 minutes, the remaining 35% would last about 81 minutes at the same
rate. Bursts and idle time can change this quickly. The estimate uses the
provider's sample time and disappears for cached readings, readings at least
15 minutes old, and windows without enough information. A missing window
length or reset time also hides the pace marker.

## Load locally

Requires Orca 1.4.312 or newer with the CLI available to its plugin worker.
From this directory, run

```sh
orca plugin dev load . --json
```

Review the grants and run the approval command Orca prints. Open the panel with
`orca plugin open local.usage-pace`. Local edits reload automatically. To remove
the development folder, run `orca plugin dev unload .`.

## Data and access

The panel reads Orca's snapshot on open, every minute while open, and when you
press refresh. The time beside a provider shows the age of its reading.
Refreshing rereads the snapshot. Each provider updates on Orca's own schedule.

Hiding **Antigravity Usage** in Orca's status bar stops its background checks.
When the main reading is empty, Usage++ shows the active account's last saved
limits as **Cached** with their original age. To resume automatic updates,
right-click the status bar and check **Antigravity Usage**.

The plugin runs a trusted Node worker with your local user access. Its only
command is `orca account list --json`. The worker reads the rate limits, checks
account identities to avoid duplicates, and keeps account IDs, emails and raw
errors out of the panel. It makes no direct provider requests and saves no
history. Providers without percentage limits appear under **No usage data**.

## Development

Orca loads the TypeScript directly. To regenerate the local types and run checks,
use

```sh
orca plugin types . --json
pnpm install --frozen-lockfile
pnpm typecheck
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
```
