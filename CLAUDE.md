# Dev HUD for Claude Code

A Claude Code add-on in two independent parts:

1. **Status line** (`statusline.js`): two lines under the prompt. Plain Node, no dependencies, reads JSON on stdin.
2. **Side pane** (`plugins/dev-hud/`): a mod (function-hooks plugin) with Agents, Tools and Usage tabs.

Current version: 0.2.1. Verified on Claude Code 2.1.355, the minimum version in the README. This repository is public: keep hostnames, IPs, logins and emails out of it. Machine-specific notes go in `CLAUDE.local.md` (git-ignored).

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

## Two accounts on one machine (ACC1 / ACC2)

The maintainer's machine runs two Claude subscriptions, and the status line starts with `[ACC1]` or `[ACC2]` to show which one is in use. **This is a local customisation: the `statusline.js` in this repository does not have it.** `install.sh` therefore removes the label (after saving a copy), and `uninstall.sh` deletes the script. On that machine, update only the pane, with `git pull`.

| Part | Where |
|---|---|
| ACC1 | `~/.claude`, started with `claude` or `claude1` |
| ACC2 | `~/.claude-2`, started with `claude2`, which sets `CLAUDE_CONFIG_DIR` |
| Launchers | `~/.local/bin/claude1`, `claude2`, and their helper `claude-accounts.sh` |
| Shared | Everything in `~/.claude-2` that is a link to `~/.claude`: settings, plugins, status line, skills, projects, history |
| Separate | Login, limits, sessions and state: the `ACC_PRIVATE` list in `claude-accounts.sh` |
| Backup | `~/.claude-accounts-backup`: good copies of the status line and the three launcher files |

The label compares `CLAUDE_CONFIG_DIR` with `.claude-2`. `claude1` must unset that variable, not point it at `~/.claude`.

### Check what broke

```bash
grep -c "'ACC2' : 'ACC1'" ~/.claude/statusline.js   # 1 = label present, 0 = lost
grep -A2 '"statusLine"' ~/.claude/settings.json     # must run ~/.claude/statusline.js
for f in settings.json plugins statusline.js skills projects; do
  [ -L ~/.claude-2/$f ] && echo "ok   $f" || echo "NOT A LINK   $f"
done
```

### Restore the label

Put the saved copy back:

```bash
cp ~/.claude-accounts-backup/statusline.js ~/.claude/statusline.js
```

Or, to move to a newer `statusline.js` from this repository and keep the label, run this from the repository folder:

```bash
cp statusline.js ~/.claude/statusline.js
node - ~/.claude/statusline.js <<'JS'
const fs = require('fs'), p = process.argv[2], anchor = 'const parts = [];\n';
const s = fs.readFileSync(p, 'utf8');
if (s.includes("'ACC2' : 'ACC1'")) process.exit(console.log('label already there'));
if (s.split(anchor).length !== 2) throw new Error('anchor not found: add the label by hand');
fs.writeFileSync(p, s.replace(anchor, () => anchor + `
  // Which subscription is billing this session (claude1 = default dir, claude2 = ~/.claude-2).
  const acc = /\\.claude-2\\/?$/.test(process.env.CLAUDE_CONFIG_DIR || '') ? 'ACC2' : 'ACC1';
  parts.push(\`\${acc === 'ACC2' ? '\\x1b[35m' : C.c}[\${acc}]\${C.x}\`);
`));
console.log('label added');
JS
```

If `statusLine` is missing from `~/.claude/settings.json`, add it back:

```json
"statusLine": { "type": "command", "command": "node ~/.claude/statusline.js", "padding": 0 }
```

### Restore the launchers

```bash
mkdir -p ~/.local/bin
cp -p ~/.claude-accounts-backup/claude1 ~/.claude-accounts-backup/claude2 ~/.claude-accounts-backup/claude-accounts.sh ~/.local/bin/
```

### Restore the sharing

`claude2` recreates missing links at every start, but never replaces a real file. If the check says `NOT A LINK` and the item exists, an update wrote a real file there and the accounts have drifted apart. Compare it with ACC1's first, since it may hold newer settings, then move it aside and link again:

```bash
f=settings.json   # the item the check named
[ -e ~/.claude-2/$f ] && [ ! -L ~/.claude-2/$f ] && mv ~/.claude-2/$f ~/.claude-2/$f.bak.$(date +%Y%m%d%H%M%S)
bash -c '. ~/.local/bin/claude-accounts.sh; sync_claude2'
```

Never link `.credentials.json` or `.claude.json`: they hold each account's own login.

### Confirm

```bash
echo '{}' | node ~/.claude/statusline.js | head -1                                   # [ACC1]
echo '{}' | CLAUDE_CONFIG_DIR=~/.claude-2 node ~/.claude/statusline.js | head -1     # [ACC2]
```

Then start `claude1` and `claude2` and check that the label and the Dev HUD pane show in both. After changing the status line or launchers on purpose, copy them to `~/.claude-accounts-backup` again.

## Releasing

1. Branch from `main`, make the change with tests, and update the README if users will see it.
2. Bump `version` in `plugin.json`.
3. Run test, validate and a live check.
4. Open a pull request and merge it to `main`.
5. Tag it: `gh release create v<version> --target main`, with notes on what users will notice.

| Version | Changes |
|---|---|
| 0.2.1 | Weekly forecast no longer wrong at low use; none below 10% used; shows the reset time |
| 0.2.0 | Agents, Tools and Usage tabs, closed-pane status, notices, limit forecast; totals no longer stop at 100 |
| 0.1.0 | Status line, and a pane with live tool calls and running subagents |

A marketplace added from a local folder is read from that folder, so its checked-out branch is what runs. Pull, then start a new session or run `/reload-plugins`.
