// Exavitech Dev HUD for Claude Code (https://exavitech.com) - MIT License
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, AgentSeen, Call, Sample, Tab, Usage, View } from '../types'
import {
  addSample, age, countAgents, countToolCall, FINAL, isStuck, keepCalls, limitName, mergeAgents, modelName,
  orderAgents, percentOf, runsOutAt, tokens, usd,
} from './metrics'

const PANE = 'dev-hud'
const TITLE = 'Dev HUD'
const SHOWN_ENDED = 6
const ANSWER_CHARS = 300
const SOON_MS = 60 * 60_000
const EDITS = new Set(['Edit', 'Write', 'NotebookEdit'])
const TABS: [Tab, string][] = [['agents', 'Agents'], ['tools', 'Tools'], ['usage', 'Usage']]
const NO_USAGE: Usage = { limits: [], samples: {} }
const FIRST_VIEW: View = { tab: 'agents' }

const calls = atom({ plugin: 'dev-hud', key: 'calls' } as const, [], { shape: 'calls-2' })
const agents = atom({ plugin: 'dev-hud', key: 'agents' } as const, [], { shape: 'agents-2' })
const tools = atom({ plugin: 'dev-hud', key: 'tools' } as const, {}, { shape: 'tools-1' })
const files = atom({ plugin: 'dev-hud', key: 'files' } as const, {}, { shape: 'files-1' })
const usage = atom({ plugin: 'dev-hud', key: 'usage' } as const, NO_USAGE, { shape: 'usage-1' })
const view = atom({ plugin: 'dev-hud', key: 'view' } as const, FIRST_VIEW, { shape: 'view-1' })
const tick = atom({ plugin: 'dev-hud', key: 'tick' } as const, 0)

const text = (e: Record<string, unknown>, k: string) => (typeof e[k] === 'string' ? (e[k] as string) : '')
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const shortPath = (p: string) => p.replace(/^\/(root|home\/[^/]+|Users\/[^/]+)\//, '~/')
const clip = (s: string, width: number) => (s.length > width ? `${s.slice(0, Math.max(0, width - 1))}…` : s)
const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// One short line saying what a tool call is about.
function describe(e: Record<string, unknown>): string {
  const file = text(e, 'file_path') || text(e, 'notebook_path') || text(e, 'path')
  return oneLine(
    text(e, 'command') || text(e, 'description') || text(e, 'pattern') || text(e, 'url') || text(e, 'query') ||
    text(e, 'skill') || shortPath(file) || text(e, 'prompt'),
  )
}

const ICON: Record<Call['state'], string> = { run: '▶', ok: '✓', err: '✗', deny: '⊘' }
const COLOR: Record<Call['state'], string> = { run: 'yellow', ok: 'green', err: 'red', deny: 'magenta' }
const AGENT_ICON: Record<Agent['status'], string> = {
  pending: '…', running: '▶', waiting: '…', idle: '…', completed: '✓', failed: '✗', killed: '■', ended: '■',
}
const agentColor = (s: Agent['status']) =>
  s === 'completed' ? 'green' : s === 'failed' ? 'red' : FINAL.has(s) ? 'magenta' : 'yellow'

// What was already said, so each event toasts once.
const warned = new Set<string>()
let status: string | undefined
let isSyncing = false
let beats = 0

function toastOnce($: EngineInterface, key: string, message: string) {
  if (warned.has(key)) return
  warned.add(key)
  $.ui.toast(message, { place: 'bar', timeoutMs: 6000 }) // the bar: a floating toast would cover the pane
}

// Brings the kept agents up to date with the engine's list.
async function syncAgents($: EngineInterface) {
  const now = await $.clock.now()
  const live = (await $.agent.list()).map((a): AgentSeen => ({
    id: a.id,
    type: a.type === 'teammate' && a.name ? a.name : a.type,
    description: oneLine(a.description),
    label: oneLine(a.label),
    status: a.status,
    startedAt: a.startTime,
    tokens: a.tokenCount,
    window: a.contextWindowSize,
    model: a.model,
    usd: a.cost?.usd,
    parentId: a.parentId,
  }))
  const before = await read($, agents)
  if (!isSame(before, mergeAgents(before, live, now))) await update($, agents, list => mergeAgents(list, live, now))

  const was = new Map(before.map(a => [a.id, a.status]))
  for (const a of live) {
    const old = was.get(a.id)
    if (!FINAL.has(a.status)) warned.delete(`end:${a.id}`)
    else if (!old || !FINAL.has(old)) {
      const name = `${a.type}: ${clip(a.description, 60)}`
      if (a.status === 'completed') toastOnce($, `end:${a.id}`, `Agent finished · ${name}`)
      if (a.status === 'failed') toastOnce($, `end:${a.id}`, `Agent failed · ${name}`)
    }
  }
}

async function changeAgent($: EngineInterface, id: string, fn: (a: Agent) => Agent) {
  // A new agent can act before the timer has seen it.
  if (!(await read($, agents)).some(a => a.id === id)) await syncAgents($)
  await update($, agents, list => list.map(a => (a.id === id ? fn(a) : a)))
}

async function syncUsage($: EngineInterface): Promise<Usage> {
  const u = await $.session.usage()
  const now = await $.clock.now()
  const before = await read($, usage)
  if (before.startedAt !== undefined && before.startedAt !== u.startedAt) {
    // /clear began a new session: the figures start over with its cost.
    await update($, agents, () => [])
    await update($, calls, () => [])
    await update($, tools, () => ({}))
    await update($, files, () => ({}))
    await update($, usage, old => ({ ...NO_USAGE, samples: old.samples }))
  }
  return update($, usage, old => {
    const samples: Record<string, Sample[]> = {}
    for (const w of u.rateLimits) {
      samples[w.kind] = addSample(old.samples[w.kind] ?? [], { at: now, percent: w.percentUsed })
    }
    return {
      ...old,
      startedAt: u.startedAt,
      usd: u.cost?.usd,
      limits: u.rateLimits.map(w => ({
        kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt ? Date.parse(w.resetsAt) : undefined,
      })),
      samples: u.rateLimits.length ? samples : old.samples,
      cache: u.promptCache && {
        expiresAt: u.promptCache.expiresAt, ttl: u.promptCache.ttl, miss: u.promptCache.lastMissCauses?.join(', '),
      },
    }
  }).then(() => read($, usage))
}

// Once a second: agents, warnings, the status entry and elapsed times.
async function beat($: EngineInterface) {
  await syncAgents($)
  const now = await $.clock.now()
  const list = await read($, agents)
  const running = (await read($, calls)).filter(c => c.state === 'run')
  const live = list.filter(a => !FINAL.has(a.status))

  for (const a of live) {
    if (isStuck(a, running.some(c => c.agentId === a.id), now)) {
      toastOnce($, `stuck:${a.id}:${a.activeAt}`, `Agent quiet for 3 min, maybe stuck · ${a.type}: ${clip(a.description, 60)}`)
    }
  }

  const soon: string[] = []
  const u = await read($, usage)
  for (const l of u.limits) {
    const at = runsOutAt(l, u.samples[l.kind] ?? [], now)
    if (at === null || l.percentUsed >= 100) continue
    const reset = `resets in ${age((l.resetsAt ?? now) - now)}`
    soon.push(`${limitName(l.kind)} limit may run out in ~${age(at - now)} (${reset})`)
    if (at - now <= SOON_MS) {
      toastOnce($, `out:${l.kind}@${l.resetsAt}`, `At this pace the ${limitName(l.kind)} limit runs out in ~${age(at - now)} (${reset})`)
    }
  }

  const isShown = (await $.ui.panes()).some(p => p.id === PANE && p.isPlaced && p.isShown)
  const n = countAgents(list)
  const parts = [
    live.length ? `${live.length} agent${live.length === 1 ? '' : 's'}` : '',
    n.failed ? `${n.failed} failed` : '',
    ...soon,
  ].filter(Boolean)
  const next = isShown || !parts.length ? undefined : parts.join(' · ')
  if (next !== status) $.ui.status((status = next))

  beats++
  if (isShown && (running.length || live.length || beats % 30 === 0)) await update($, tick, t => t + 1)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'hud', description: 'Open the Dev HUD pane (subagents, tool calls, usage)' })
    void $.ui.open({ id: PANE, title: TITLE })
    await syncUsage($).catch(() => undefined) // no figures yet: session.measure brings them

    $.clock.every(1000, () => {
      if (isSyncing) return
      isSyncing = true
      void beat($)
        .catch(() => undefined) // the next beat tries again
        .finally(() => { isSyncing = false })
    })
    return next(e)
  })

  on('command.run', { command: 'hud' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Dev HUD opened.' }
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const { agentId } = e
    const call: Call = {
      id: e.tool_use_id, tool: e.tool, what: describe(input), agentId, startedAt: await $.clock.now(), state: 'run',
    }
    await update($, calls, list => keepCalls([...list, call]))

    const finish = async (state: Call['state']) => {
      const endedAt = await $.clock.now()
      await update($, calls, list => list.map(c => (c.id === call.id ? { ...c, state, endedAt } : c)))
      await update($, tools, all => countToolCall(all, call.tool, state, endedAt - call.startedAt))
      if (agentId) await changeAgent($, agentId, a => ({ ...a, calls: (a.calls ?? 0) + 1, activeAt: endedAt }))
      const path = text(input, 'file_path') || text(input, 'notebook_path')
      if (state !== 'ok' || !path || !EDITS.has(call.tool)) return
      const by = agentId ? (await read($, agents)).find(a => a.id === agentId)?.type ?? 'agent' : 'main'
      await update($, files, all => {
        const f = all[path] ?? { edits: 0, by: [] }
        return { ...all, [path]: { edits: f.edits + 1, by: f.by.includes(by) ? f.by : [...f.by, by] } }
      })
    }

    let ran
    try {
      ran = await next(e)
    } catch (error) {
      await finish('err').catch(() => undefined)
      throw error
    }
    await finish(ran.deny !== undefined ? 'deny' : ran.isError ? 'err' : 'ok')
    return ran
  }).catch(($, e, next) => next(e)) // never let the HUD block a tool; a call that ran is not run again

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      const { usd: turnStartUsd } = await syncUsage($)
      await update($, usage, u => ({ ...u, turnStartUsd }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId) {
      const answer = clip(oneLine(e.answer), ANSWER_CHARS)
      if (answer) await changeAgent($, e.agentId, a => ({ ...a, answer }))
    } else if (e.usage) {
      const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = e.usage
      const now = await syncUsage($)
      const spent = now.usd !== undefined && now.turnStartUsd !== undefined
        ? Math.max(0, now.usd - now.turnStartUsd)
        : undefined
      const lastTurn = {
        usd: spent, output: output_tokens, cached: cache_read_input_tokens,
        input: input_tokens + cache_read_input_tokens + cache_creation_input_tokens,
      }
      await update($, usage, u => ({ ...u, lastTurn }))
    }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    for (const w of e.rateLimits) {
      if (w.percentUsed >= 90) {
        toastOnce($, `${w.kind}@${w.resetsAt ?? ''}`, `${limitName(w.kind)} limit at ${Math.round(w.percentUsed)}%`)
      }
    }
    await syncUsage($)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    await read($, tick)
    const now = await $.clock.now()
    const shown = await read($, view)
    const width = Math.max(20, e.props.bodyColumns - 2)
    const all = await read($, agents)
    const list = await read($, calls)
    const agentName = (id: string) => all.find(a => a.id === id)?.type ?? 'agent'

    const callLine = (c: Call, indent = '') => (
      <Text wrap="truncate-end">
        <Text color={COLOR[c.state]}>{indent}{ICON[c.state]} </Text>
        <Text bold>{c.tool}</Text>
        {c.agentId && !indent ? <Text color="cyan"> [{agentName(c.agentId)}]</Text> : null}
        <Text dimColor> {age((c.endedAt ?? now) - c.startedAt)} </Text>
        <Text>{c.what}</Text>
      </Text>
    )

    const agentsTab = async () => {
      const n = countAgents(all)
      const cost = all.reduce((sum, a) => sum + (a.usd ?? 0), 0)
      const rows = orderAgents(all)
      let ended = 0
      const visible = rows.filter(r =>
        !FINAL.has(r.agent.status) || shown.isAll || r.agent.id === shown.open || ended++ < SHOWN_ENDED)
      const stats = Object.values(await read($, tools))
      const running = list.filter(c => c.state === 'run')
      const total = stats.reduce((sum, s) => sum + s.calls, 0) + running.length
      const failed = stats.reduce((sum, s) => sum + s.failed, 0)
      const room = Math.max(3, e.props.scroll.bodyRows - 6 - visible.length - (shown.open ? 9 : 0) - running.length)
      const done = list.filter(c => c.state !== 'run').slice(-room).reverse()

      const agentRow = ({ agent: a, depth }: { agent: Agent; depth: number }) => {
        const context = percentOf(a.tokens, a.window)
        const isOpen = shown.open === a.id
        const words = [
          a.type, age((a.endedAt ?? now) - a.startedAt), modelName(a.model), a.tokens ? tokens(a.tokens) : '',
          context === undefined || !a.tokens ? '' : `ctx ${context}%`, `${a.calls ?? 0} ${a.calls === 1 ? 'call' : 'calls'}`,
        ].filter(Boolean).join('  ')
        const lead = `${'  '.repeat(depth)}${isOpen ? '▾' : '▸'} `
        const mine = list.filter(c => c.agentId === a.id).slice(-5)
        return (
          <Box flexDirection="column">
            <Button
              key={`agent:${a.id}`}
              plain
              onPress={() => update($, view, v => ({ ...v, open: v.open === a.id ? undefined : a.id, note: undefined }))}
            >
              {lead}
              <Text color={agentColor(a.status)}>{AGENT_ICON[a.status]} </Text>
              {clip(`${words}  ${a.description}`, width - lead.length - 2)}
            </Button>
            {isOpen && (
              <Box flexDirection="column" paddingLeft={4}>
                <Text>{a.description}</Text>
                <Text dimColor>
                  {a.status}{a.usd === undefined ? '' : ` · est. ${usd(a.usd)}`}
                  {a.parentId ? ` · started by ${agentName(a.parentId)}` : ''}
                </Text>
                {!FINAL.has(a.status) && a.label !== a.description && <Text wrap="truncate-end">Now: {a.label}</Text>}
                {mine.map(c => callLine(c, ' '))}
                {a.answer && <Text>Answer: {a.answer}</Text>}
                <Button
                  key={`view:${a.id}`}
                  label="Open transcript"
                  onPress={async () => {
                    const { deny } = await $.ui.view({ agentId: a.id })
                    await update($, view, v => ({ ...v, note: deny && `Can't open it: ${deny}` }))
                  }}
                />
                {shown.note && <Text color="yellow">{shown.note}</Text>}
              </Box>
            )}
          </Box>
        )
      }

      return (
        <Box flexDirection="column">
          <Text bold>
            Agents <Text dimColor>
              {all.length === 0 ? 'none yet' : `${n.running} running · ${n.done} done`}
              {n.stopped ? ` · ${n.stopped} stopped` : ''}
            </Text>
            {n.failed ? <Text color="red"> · {n.failed} failed</Text> : null}
            {cost > 0 ? <Text dimColor>  est. {usd(cost)}</Text> : null}
          </Text>
          {visible.map(agentRow)}
          {(shown.isAll || rows.length > visible.length) && (
            <Button
              key="all"
              plain
              dimColor
              label={shown.isAll ? 'Show fewer' : `Show ${rows.length - visible.length} more`}
              onPress={() => update($, view, v => ({ ...v, isAll: !v.isAll }))}
            />
          )}
          <Text> </Text>
          <Text bold>
            Recent calls <Text dimColor>{total} total</Text>
            {failed ? <Text color="red"> · {failed} failed</Text> : null}
          </Text>
          {running.map(c => callLine(c))}
          {done.map(c => callLine(c))}
        </Box>
      )
    }

    const toolsTab = async () => {
      const stats = Object.entries(await read($, tools)).sort((a, b) => b[1].totalMs - a[1].totalMs)
      const edited = Object.entries(await read($, files)).sort((a, b) => b[1].edits - a[1].edits)
      return (
        <Box flexDirection="column">
          <Text bold>Tools <Text dimColor>most time first</Text></Text>
          {stats.length === 0 && <Text dimColor>  none yet</Text>}
          {stats.map(([name, s]) => (
            <Text wrap="truncate-end">
              <Text bold>{name}</Text>
              <Text dimColor>  {s.calls} {s.calls === 1 ? 'call' : 'calls'} · {age(s.totalMs)} total · slowest {age(s.slowestMs)}</Text>
              {s.failed ? <Text color="red"> · {percentOf(s.failed, s.calls)}% failed</Text> : null}
            </Text>
          ))}
          <Text> </Text>
          <Text bold>Files edited <Text dimColor>{edited.length || ''}</Text></Text>
          {edited.length === 0 && <Text dimColor>  none yet</Text>}
          {edited.map(([path, f]) => (
            <Text wrap="truncate-middle">
              {f.edits}× {shortPath(path)}<Text color="cyan"> [{f.by.join(', ')}]</Text>
            </Text>
          ))}
        </Box>
      )
    }

    const usageTab = async () => {
      const u = await read($, usage)
      const subs = all.reduce((sum, a) => sum + (a.usd ?? 0), 0)
      const turn = u.lastTurn
      const left = u.cache?.expiresAt === undefined ? 0 : u.cache.expiresAt - now
      return (
        <Box flexDirection="column">
          <Text bold>Limits <Text dimColor>whole account</Text></Text>
          {u.limits.length === 0 && <Text dimColor>  no reading yet</Text>}
          {u.limits.map(l => {
            const at = runsOutAt(l, u.samples[l.kind] ?? [], now)
            const color = l.percentUsed >= 90 ? 'red' : l.percentUsed >= 70 ? 'yellow' : 'green'
            const isOver = l.resetsAt !== undefined && l.resetsAt <= now
            return (
              <Text>
                {limitName(l.kind)} <Text color={color}>{Math.round(l.percentUsed)}%</Text>
                {l.resetsAt === undefined ? '' : isOver ? ' · has reset since' : ` · resets in ${age(l.resetsAt - now)}`}
                {isOver ? null : l.percentUsed >= 100 ? <Text color="red"> · used up</Text>
                  : at !== null ? <Text color="yellow"> · runs out in ~{age(at - now)} at this pace</Text>
                    : null}
              </Text>
            )
          })}
          <Text> </Text>
          <Text bold>Cost <Text dimColor>estimates, not a bill</Text></Text>
          {u.usd === undefined ? <Text dimColor>  no reading yet</Text> : (
            <Text>Session {usd(u.usd)} · main chat {usd(Math.max(0, u.usd - subs))} · agents {usd(subs)}</Text>
          )}
          {turn && (
            <Text>
              Last turn {turn.usd === undefined ? '' : `${usd(turn.usd)} (with agents running then) · `}
              {tokens(turn.input)} in ({percentOf(turn.cached, turn.input) ?? 0}% cached) · {tokens(turn.output)} out
            </Text>
          )}
          <Text> </Text>
          <Text bold>Prompt cache</Text>
          {!u.cache ? <Text dimColor>  no reading yet</Text>
            : left > 0 ? <Text>Warm, {age(left)} left of {u.cache.ttl}</Text>
              : <Text color="yellow">Cold: the next message caches everything again</Text>}
          {u.cache?.miss && <Text dimColor>Last miss: {u.cache.miss.replace(/_/g, ' ')}</Text>}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box gap={1}>
          {TABS.map(([id, label]) => (
            <Button
              key={`tab:${id}`}
              label={label}
              variant={shown.tab === id ? 'primary' : 'secondary'}
              onPress={() => update($, view, v => ({ ...v, tab: id, note: undefined }))}
            />
          ))}
          {e.props.view.agentId && (
            <Button key="main" label="Back to main chat" onPress={() => $.ui.view({})} />
          )}
        </Box>
        {shown.tab === 'tools' ? await toolsTab() : shown.tab === 'usage' ? await usageTab() : await agentsTab()}
      </Box>
    )
  })
}
