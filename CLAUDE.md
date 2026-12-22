# Dev HUD for Claude Code

A Claude Code add-on in two independent parts:

1. **Status line** (`statusline.js`): two lines under the prompt. Plain Node, no dependencies, reads JSON on stdin.
2. **Side pane** (`plugins/dev-hud/`): a mod (function-hooks plugin) with Agents, Tools and Usage tabs.

Verified on Claude Code 2.1.355, the minimum version in the README. This repository is public: keep hostnames, IPs, account names and personal paths out of it. Machine-specific notes go in `CLAUDE.local.md` (git-ignored).

## Files

| Path | Holds |
|---|---|
| `plugins/dev-hud/hooks/register.tsx` | Event hooks, stored state, notices, the pane's drawing |
| `plugins/dev-hud/hooks/metrics.ts` | Pure calculations and formatting, no `$` |
| `plugins/dev-hud/hooks/metrics.test.ts`, `pane.test.tsx` | Tests; `pane.test.tsx` has a fake engine (`engine(on)`) |
| `plugins/dev-hud/types/index.d.ts` | Types, and the state contract (`PluginState`) |
| `plugins/dev-hud/.claude-plugin/plugin.json` | Manifest and version |
| `.claude-plugin/marketplace.json` | Makes this repository installable as the `exavitech` marketplace |
| `install.sh`, `uninstall.sh` | Install or remove both parts for the current user |

`plugins/dev-hud/tsconfig.json` and `.claude-plugin/types/` are written by Claude Code when it loads the mod from a folder. They are ignored by git. The generated types are the API reference: grep them.

## Commands

```bash
claude plugin test plugins/dev-hud       # all tests
claude plugin validate plugins/dev-hud   # manifest, hooks and type errors
claude --plugin-dir "$PWD/plugins/dev-hud"   # try it live, nothing installed
echo '{}' | node statusline.js           # status line smoke test
```

Run test and validate before every commit. `validate` can pass "with warnings" that are real type errors, so read them. Then check the pane live: tests see what it contains, not how it looks on screen.

Never test `install.sh` against a real home folder. It replaces `~/.claude/statusline.js` (saving a copy if it differs) and edits `settings.json`. Use a temporary `HOME` and a stub `claude` on `PATH`.

## How the pane works

- **Timer:** `beat()` runs every second: `syncAgents()`, stuck and limit warnings, the status entry shown while the pane is closed, then a redraw if something is running.
- **Agents:** the engine drops finished agents from `$.agent.list()`, so `mergeAgents()` keeps every one. An agent that vanishes before its result is seen is `ended`, not `completed`. Only the 50 newest finished agents keep their answer extract.
- **Tool calls:** the `tool.call` hook feeds two things: a display list capped at 100 (`keepCalls`, never drops a running call) and uncapped per-tool totals. Take totals from the second, never from the list.
- **Usage:** `syncUsage()` reads `$.session.usage()`. A changed `startedAt` means `/clear`, so the figures start over.
- **Forecast:** for the 5-hour window, `forecast()` uses the pace of the last 30 minutes once it spans 10, else the average since the window began. The weekly window always uses the average: readings are whole percents, so one step in 30 minutes once read as "out in 2 days" at 1% used. `runsOutAt()` gives nothing below 10% used. Limits are account-wide, so other sessions count.
- **Last-turn cost** is the change in session cost over the turn, so it includes agents running at that time.

## Rules

- The HUD must never block or repeat a tool call. Keep `.catch(($, e, next) => next(e))` on `tool.call`: `next(e)` there replays a call that already ran.
- When a stored value's shape changes, bump its `shape` tag (`agents-2` to `agents-3`). Stored values outlive a reload.
- Declare every state key in `types/index.d.ts`. Never write state while drawing.
- Write state only when it changed: each write redraws the pane.
- Read time with `$.clock.now()`, not `Date.now()`, so tests can move the clock.
- Give every Button its own `key`.
- `$.ui.view()` works only inside a button press.
- Send notices with `toastOnce()`. It uses the notification bar, because floating toasts cover the pane's tabs.
- Call costs estimates wherever they are shown.
- Everything stays local: no network or model calls.

## Known limits

- File edits made through shell commands are not counted.
- "Maybe stuck" is a guess: 3 minutes with no new tokens and no call in progress.
- `statusline.js` gets no subagent data from Claude Code, so agent figures belong in the pane.

## Releasing

1. Branch from `main`, make the change with tests, and update the README if users will see it.
2. Bump `version` in `plugin.json`.
3. Run test, validate and a live check.
4. Open a pull request and merge it to `main`.

A marketplace added from a local folder is read from that folder, so its checked-out branch is what runs. Pull, then start a new session or run `/reload-plugins`.
