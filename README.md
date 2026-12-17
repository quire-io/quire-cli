# Quire CLI

A command-line interface to the [Quire API](https://quire.io/dev/api/) for terminal users and shell scripts.

## What it is

`@quire-io/quire-cli` wraps the Quire REST API for direct human + shell use:

- **Single-user, runs locally.** No server, no database. The signed-in user is whoever ran `quire login` on this machine.
- **OAuth login** via loopback redirect + PKCE. Tokens stored in `~/.config/quire/credentials.json` (mode `0600`) or the OS keychain when available.
- **Composable output.** Human-readable tables by default; `--json` for `jq`; `--quiet` for ID-only output that pipes into `xargs`.
- **Full Quire API coverage** — tasks (incl. recurrence, approval, timelogs, bulk ops), projects, organizations, comments, chats, documents, insights, custom fields, undo-remove.

## What it isn't

- Not a hosted / SaaS tool — runs on your laptop.
- Not an interactive TUI dashboard — v1 is headless subcommands only.

## Install

```bash
# npm (most users)
npm i -g @quire-io/quire-cli

# Homebrew (macOS / Linux)
brew install quire-io/quire/quire

# Try without installing
npx @quire-io/quire-cli --help

# Or grab a single-file binary from GitHub Releases
# https://github.com/quire-io/quire-cli/releases
```

The macOS binaries on the Releases page are not yet Developer ID signed, so a browser
download carries a quarantine flag and Gatekeeper blocks the first run. Clear it once:

```bash
xattr -d com.apple.quarantine ./quire-darwin-arm64
```

This applies only to binaries downloaded through a browser — npm and Homebrew installs
are unaffected.

## Usage

```bash
quire login                                # one-time OAuth setup
quire whoami                               # confirm you're signed in

quire project list
quire task list <project>
quire task tree <task-id> --depth full     # recursive subtree view
quire task search "release notes" --mine
quire task search --project <project> --status completed --toggled thisWeek

quire task create <project> --name "Ship CLI v1" --due 2026-06-30
quire task complete <task-id>

quire mine --all-orgs --json | jq '.[].name'   # script-friendly
```

Run `quire --help` (or `quire <command> --help`) for the full command reference, or see
[COVERAGE.md](https://github.com/quire-io/quire-cli/blob/main/COVERAGE.md) for every command and flag on one page.

## Using with AI

See [AI_GUIDE.md](https://github.com/quire-io/quire-cli/blob/main/AI_GUIDE.md) for recipes pairing the CLI with an LLM (Claude, ChatGPT, etc.) — project digests, weekly standups, bulk task creation from meeting notes, and more.

## Using from OpenClaw

OpenClaw users can install the [Quire skill from ClawHub](https://github.com/quire-io/openclaw-quire-skill) so chat agents can read your tasks and projects through this CLI:

```bash
openclaw skills install quire
```

Auth reuses the existing `quire login` token store — no extra credentials.

## Updating

How you update depends on how you installed:

| Installed via | Upgrade command |
| --- | --- |
| `npm i -g` | `npm i -g @quire-io/quire-cli@latest` |
| Homebrew | `brew upgrade quire` |
| `npx` | nothing — `npx @quire-io/quire-cli` always pulls the latest unless you pinned a version |
| GitHub Releases binary | re-download from <https://github.com/quire-io/quire-cli/releases> and replace the binary on `$PATH` |

Check your installed version with `quire --version` and compare against the [Releases page](https://github.com/quire-io/quire-cli/releases).

## Signing out

`quire logout` revokes this computer's access token on the Quire server, so
it stops working at once, and removes the local credentials file. If the
revoke fails (no network, no reply within 10 seconds, or an error from
Quire), the file is still removed, and `logout` warns that the token may
still work; `--verbose` shows why.

Quire CLI stays listed in your apps at <https://quire.io/apps>, and stays
signed in on your other computers. To sign out all of them, say because a
device is lost or compromised, remove Quire CLI there.

## Related

- [Quire](https://quire.io) — the product this CLI talks to.
- [Quire API docs](https://quire.io/dev/api/)

## Contributing

Open an issue to discuss before sending a PR.

If your change adds or renames a command or flag, run `npm run gen-coverage` and commit the
refreshed [COVERAGE.md](https://github.com/quire-io/quire-cli/blob/main/COVERAGE.md) — CI runs `npm run check-coverage` and fails on a diff.

## License

[ISC](LICENSE) © Potix Corporation
