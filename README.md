# orca-plugins

Plugins for [Orca](https://github.com/stablyai/orca), published through the catalog in
[`orca-catalog.json`](orca-catalog.json).

| Plugin | Install id | |
| --- | --- | --- |
| [PR Feedback](pr-feedback/) | `digitalindy.pr-feedback` | Sends failed checks, reviews, comments and merge conflicts on your PRs to the chat agent in the PR's worktree. |
| [Usage++](usage-pace/) | `local.usage-pace` (local only) | Compares provider usage with an even pace and lists upcoming resets in the right sidebar. |

## Install

Add this repository as a catalog once, then install from it:

```sh
orca plugin catalog add digitalindy/orca-plugins
orca plugin install digitalindy.pr-feedback
```

Each command stops with `approval_required`, lists what it would grant, and prints the same command
with `--approve <fingerprint>`. Run that to approve it.

Or, in Orca: Settings → Plugins → **⋯** → **Catalog sources…**, add
`https://github.com/digitalindy/orca-plugins.git` with ref `main`, then filter by
**digitalindy Orca Plugins** and install.

To update: `orca plugin update digitalindy.pr-feedback`, or `orca plugin update --all`.

## Release a new version

The catalog pins each release to a commit and a hash of the plugin's files, so a change reaches
users only once it is listed here. For a plugin in `<dir>`:

1. Bump `version` in `<dir>/orca-plugin.json`, build if it has a build step, and commit.
2. Put the release entry for that commit first in the plugin's `releases`. Orca offers the first one
   the user's Orca can run, so leave older releases listed below it:

   ```sh
   entry=$(orca plugin release-entry <dir> --json | jq '.result.entry')
   jq --argjson e "$entry" '(.plugins[] | select(.id == "digitalindy.<id>") | .releases) |= [$e] + .' \
     orca-catalog.json > orca-catalog.json.tmp && mv orca-catalog.json.tmp orca-catalog.json
   ```

   `release-entry` prints `local.<id>` as the key; the catalog id is always `digitalindy.<id>`.
3. `orca plugin validate orca-catalog.json`, commit, and push both commits.

A new plugin gets its own directory and its own entry in `plugins`, with `source.path` set to that
directory.
