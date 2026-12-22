// Exavitech Dev HUD: the figures behind the pane. Pure functions, no `$`.
import type { Agent, AgentSeen, AgentState, Call, CallState, Limit, LimitWindow, Sample, ToolStat } from '../types'

const MINUTE = 60_000
const KEEP_ANSWERS = 50
const KEEP_CALLS = 100
const KEEP_SAMPLES = 180
const RECENT_MS = 30 * MINUTE
const MIN_SPAN_MS = 10 * MINUTE
const DAY_MS = 1440 * MINUTE
const MIN_USED = 10
export const STUCK_MS = 3 * MINUTE

export const FINAL: ReadonlySet<AgentState> = new Set<AgentState>(['completed', 'failed', 'killed', 'ended'])

export function countAgents(list: readonly Agent[]) {
  const n = { running: 0, done: 0, failed: 0, stopped: 0 }
  for (const a of list) {
    if (a.status === 'completed') n.done++
    else if (a.status === 'failed') n.failed++
    else if (FINAL.has(a.status)) n.stopped++
    else n.running++
  }
  return n
}

// The engine drops finished agents after a while; the HUD keeps them.
export function mergeAgents(before: readonly Agent[], live: readonly AgentSeen[], now: number): Agent[] {
  const old = new Map(before.map(a => [a.id, a]))
  const ids = new Set(live.map(a => a.id))
  const gone = before
    .filter(a => !ids.has(a.id))
    .map(a => (FINAL.has(a.status) ? a : { ...a, status: 'ended' as const, endedAt: now }))
  const here = live.map((a): Agent => {
    const was = old.get(a.id)
    return {
      ...a,
      calls: was?.calls,
      answer: was?.answer,
      activeAt: was && was.tokens === a.tokens ? was.activeAt : now,
      endedAt: FINAL.has(a.status) ? was?.endedAt ?? now : undefined,
    }
  })
  // Every agent stays, so counts and costs hold; only old answers go.
  const all = [...gone, ...here]
  const active = all.filter(a => !FINAL.has(a.status))
  const ended = all.filter(a => FINAL.has(a.status)).sort(newestEnd)
  return [...active, ...ended.map((a, i) => (i < KEEP_ANSWERS || !a.answer ? a : { ...a, answer: undefined }))]
}

const newestEnd = (a: Agent, b: Agent) => (b.endedAt ?? 0) - (a.endedAt ?? 0)

// Running first, then newest finished, with each agent's children beneath it.
export function orderAgents(list: readonly Agent[]): { agent: Agent; depth: number }[] {
  const ids = new Set(list.map(a => a.id))
  const sorted = [...list].sort((a, b) => {
    const ended = Number(FINAL.has(a.status)) - Number(FINAL.has(b.status))
    return ended || (FINAL.has(a.status) ? newestEnd(a, b) : a.startedAt - b.startedAt)
  })
  const rows: { agent: Agent; depth: number }[] = []
  const add = (agent: Agent, depth: number) => {
    rows.push({ agent, depth })
    for (const kid of sorted) if (kid.parentId === agent.id) add(kid, depth + 1)
  }
  for (const a of sorted) if (!a.parentId || !ids.has(a.parentId)) add(a, 0)
  return rows
}

export function isStuck(a: Agent, hasRunningCall: boolean, now: number): boolean {
  return a.status === 'running' && !hasRunningCall && now - a.activeAt >= STUCK_MS
}

export function countToolCall(
  stats: Readonly<Record<string, ToolStat>>, tool: string, state: CallState, ms: number,
): Record<string, ToolStat> {
  const s = stats[tool] ?? { calls: 0, failed: 0, totalMs: 0, slowestMs: 0 }
  return {
    ...stats,
    [tool]: {
      calls: s.calls + 1,
      failed: s.failed + (state === 'err' ? 1 : 0),
      totalMs: s.totalMs + ms,
      slowestMs: Math.max(s.slowestMs, ms),
    },
  }
}

export function tokens(n: number): string {
  if (n < 1000) return String(n)
  return n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`
}

export function percentOf(n: number, whole: number | undefined): number | undefined {
  return whole ? Math.round((n / whole) * 100) : undefined
}

// One sample a minute. A lower reading means the window was reset.
export function addSample(list: readonly Sample[], next: Sample): Sample[] {
  const last = list[list.length - 1]
  if (!last || next.percent < last.percent) return [next]
  const isSameMinute = Math.floor(next.at / MINUTE) === Math.floor(last.at / MINUTE)
  return [...(isSameMinute ? list.slice(0, -1) : list), next].slice(-KEEP_SAMPLES)
}

/**
 * When a limit reaches 100% if work goes on at this pace, in milliseconds
 * since the epoch; `now` once it is used up, null when there is no pace.
 *
 * `samples` are oldest first, about a minute apart, and may be empty (a new
 * session). The window began at `window.resetsAt - window.lengthMs`.
 */
export function forecast(samples: readonly Sample[], window: LimitWindow, now: number): number | null {
  const used = window.percentUsed
  if (used >= 100) return now
  // The last half hour's pace, once it spans ten minutes; else the window's average.
  // A window of days always takes its average: readings are whole percents, so one
  // step in half an hour would read as a limit gone in two days.
  // A reading holds until the next one, so an older one says where the half hour began.
  const start = now - RECENT_MS
  const first = samples.filter(s => s.at <= start).pop() ?? samples[0]
  const from = window.lengthMs <= DAY_MS && first && now - first.at >= MIN_SPAN_MS
    ? { at: Math.max(first.at, start), percent: first.percent }
    : { at: window.resetsAt - window.lengthMs, percent: 0 }
  const pace = (used - from.percent) / (now - from.at)
  return pace > 0 && Number.isFinite(pace) ? now + (100 - used) / pace : null
}

const LENGTH_MS: Record<string, number> = { five_hour: 300 * MINUTE, seven_day: 7 * DAY_MS }

// When a limit runs out, if that comes before it resets; else null. A barely
// used limit has no forecast: too little to judge a pace by.
export function runsOutAt(limit: Limit, samples: readonly Sample[], now: number): number | null {
  const lengthMs = LENGTH_MS[limit.kind]
  const { resetsAt } = limit
  if (!lengthMs || !resetsAt || resetsAt <= now || limit.percentUsed < MIN_USED) return null
  const at = forecast(samples, { ...limit, resetsAt, lengthMs }, now)
  return at !== null && at < resetsAt ? at : null
}

export function limitName(kind: string): string {
  return kind === 'five_hour' ? '5-hour' : kind === 'seven_day' ? 'weekly' : kind.replace(/_/g, ' ')
}

// The newest calls, never dropping one still running.
export function keepCalls(list: readonly Call[]): Call[] {
  let extra = list.length - KEEP_CALLS
  return list.filter(c => c.state === 'run' || extra-- <= 0)
}

export function modelName(id: string | undefined): string {
  const family = id?.match(/fable|opus|sonnet|haiku/i)?.[0].toLowerCase()
  return family ? family[0]!.toUpperCase() + family.slice(1) : id ?? ''
}

export function usd(n: number): string {
  return n > 0 && n < 0.005 ? '<$0.01' : `$${n.toFixed(2)}`
}

export function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h${String(m % 60).padStart(2, '0')}m` : `${Math.floor(h / 24)}d${h % 24}h`
}
