<p align="center">
  <a href="https://exavitech.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/exavitech-logo-dark.svg">
      <img alt="Exavitech" src="assets/exavitech-logo.svg" width="420">
    </picture>
  </a>
</p>

<h1 align="center">Dev HUD for Claude Code</h1>

<p align="center">
  See what Claude Code is doing, where it is running, and how much of your usage limit is left, all at a glance.<br>
  By <a href="https://exavitech.com">Exavitech</a> · MIT License
</p>

---

## What you get

### 1. Two-line status line

```
Opus 5.5 │ ctx ▓▓▓░░░░░ 38% │ 5h 23% ⟳1h52m │ wk 61% ⟳3d4h │ $1.84
deploy@web-01 203.0.113.10 │ 📁 ~/sites/shop │ ⎇ main ±3 │ +120/-8 │ effort high │ cache 97%
```

| Segment | Meaning |
|---|---|
| `ctx` | Context window used |
| `5h` / `wk` | 5-hour and weekly usage limits, with time until reset (`⟳`) |
| `$` | Session cost |
| `user@host ip` | Which server you are on. **Turns red** when the hostname contains `prod`, `production` or `live` |
| `📁` | Current folder (and project folder if different) |
| `⎇` | Git branch: `±N` changed files, `✓` clean |
| `+A/-D` | Lines added and removed this session |

Percentages are green below 70%, yellow from 70% and red from 90%.

### 2. Dev HUD side pane (Claude Code mod)

```
[ Agents ] [ Tools ] [ Usage ]
Agents 1 running · 5 done · 1 failed  est. $0.84
▸ ▶ Explore  1m12s  Haiku  41k  ctx 21%  14 calls  Find auth handlers
▾ ✗ general-purpose  3m40s  Opus  88k  ctx 9%  31 calls  Fix the tests
      failed · est. $0.52
      ✗ Bash 3s npm test
      [ Open transcript ]

Recent calls 342 total · 4 failed
▶ Bash 12s npm test
✓ Edit [Explore] 0s ~/site/app.cfm
```

- **Agents**: how many are running, done and failed, with each one's time, model, tokens, context use and tool calls. Press an agent for its current activity, last calls, estimated cost and answer, or to open its transcript. Finished agents stay listed
- **Tools**: calls, time and failure rate for each tool, and the files edited with who edited them (edits made through shell commands are not seen)
- **Usage**: when each limit would run out at your current pace, cost of the last turn, main chat against agents, and how long the prompt cache stays warm
- With the pane closed, running and failed agents show under the prompt, along with any limit due to run out before it resets
- A notice by the prompt when an agent finishes, fails or has been quiet for 3 minutes, when a limit would run out within the hour, and when one passes 90%
- Open it any time with **`/hud`**

Costs are Claude Code's own estimates, not a bill. The forecast is a guess at when you would run out, not when the limit resets. It starts once 10% is used. The 5-hour one uses the last 30 minutes, or the average since the window began when there is too little history; the weekly one always uses the average. Limits cover your whole account, so other sessions count too.

## Requirements

- Claude Code **2.1.355 or later**, with a Claude subscription (the usage-limit figures appear only on subscription plans)
- Node.js (for the status line)
- git (optional; enables the branch segment)
- Linux or macOS

## Install

**Everything (status line + side pane):**

```bash
git clone https://github.com/exavitech/claude-dev-hud.git ~/claude-dev-hud
bash ~/claude-dev-hud/install.sh
```

Keep the cloned folder: the side pane is loaded from it. Start a new `claude` session afterwards.

**Side pane only**, at the Claude Code prompt:

```
/plugin install dev-hud --marketplace exavitech/claude-dev-hud
```

From a shell: `claude plugin install dev-hud --marketplace exavitech/claude-dev-hud`

## Update

```bash
git -C ~/claude-dev-hud pull && bash ~/claude-dev-hud/install.sh
```

## Uninstall

```bash
bash ~/claude-dev-hud/uninstall.sh
```

This removes the side pane, the status line entry (your `settings.json` is backed up first) and the status line script.

## Privacy

Everything runs locally. The side pane reads this session's agents, tool calls and usage from Claude Code, and keeps short extracts for the session only. The status line reads the JSON Claude Code passes it, plus your hostname, local IP and git status. Nothing is sent anywhere. Set `STATUSLINE_DEBUG=1` to save the last status line input to `~/.claude/statusline-last.json` for troubleshooting.

## License

[MIT](LICENSE) © [Exavitech](https://exavitech.com)
