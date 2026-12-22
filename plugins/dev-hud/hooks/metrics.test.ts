import { describe, expect, test } from 'claude-code/testing'

import type { Agent, AgentSeen, LimitWindow, Sample } from '../types'
import {
  addSample, countAgents, countToolCall, FINAL, forecast, isStuck, keepCalls, mergeAgents,
  modelName, orderAgents, percentOf, runsOutAt, tokens, usd,
} from './metrics'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = 1_800_000_000_000

const seen = (over: Partial<AgentSeen> = {}): AgentSeen => ({
  id: 'a1', type: 'Explore', description: 'Find auth', label: 'Reading', status: 'running',
  startedAt: NOW - MIN, tokens: 1000, ...over,
})
const agent = (over: Partial<Agent> = {}): Agent => ({ ...seen(), activeAt: NOW, ...over })

describe('agents', () => {
  test('counts by outcome', () => {
    const list = [
      agent(), agent({ status: 'waiting' }), agent({ status: 'completed' }),
      agent({ status: 'failed' }), agent({ status: 'killed' }), agent({ status: 'ended' }),
    ]
    expect(countAgents(list)).toEqual({ running: 2, done: 1, failed: 1, stopped: 2 })
  })

  test('a finished agent gets an end time that then stays', () => {
    const one = mergeAgents([agent()], [seen({ status: 'completed' })], NOW)
    expect(one[0]?.endedAt).toBe(NOW)
    const two = mergeAgents(one, [seen({ status: 'completed' })], NOW + MIN)
    expect(two[0]?.endedAt).toBe(NOW)
  })

  test('an agent the engine drops stays listed', () => {
    expect(mergeAgents([agent({ status: 'completed', endedAt: 5 })], [], NOW)[0]?.status).toBe('completed')
    const gone = mergeAgents([agent()], [], NOW)[0]
    expect(gone?.status).toBe('ended')
    expect(gone?.endedAt).toBe(NOW)
  })

  test('a resumed agent is running again', () => {
    const back = mergeAgents([agent({ status: 'completed', endedAt: 5 })], [seen()], NOW)[0]
    expect(back?.status).toBe('running')
    expect(back?.endedAt).toBe(undefined)
  })

  test('activity moves only when tokens do', () => {
    const old = agent({ activeAt: 7 })
    expect(mergeAgents([old], [seen()], NOW)[0]?.activeAt).toBe(7)
    expect(mergeAgents([old], [seen({ tokens: 2000 })], NOW)[0]?.activeAt).toBe(NOW)
  })

  test('every agent stays counted, old answers are let go', () => {
    const old = Array.from({ length: 80 }, (_, i) =>
      agent({ id: `d${i}`, status: 'completed', endedAt: i, answer: 'x' }))
    const list = mergeAgents(old, [], NOW)
    expect(countAgents(list).done).toBe(80)
    expect(list.filter(a => a.answer).length).toBe(50)
    expect(list.find(a => a.id === 'd79')?.answer).toBe('x')
  })

  test('running first, then newest finished, children under parents', () => {
    const list = [
      agent({ id: 'old', status: 'completed', endedAt: 1 }),
      agent({ id: 'new', status: 'failed', endedAt: 2 }),
      agent({ id: 'kid', parentId: 'live', status: 'completed', endedAt: 3 }),
      agent({ id: 'live' }),
    ]
    expect(orderAgents(list).map(r => [r.agent.id, r.depth])).toEqual([
      ['live', 0], ['kid', 1], ['new', 0], ['old', 0],
    ])
  })

  test('stuck needs three quiet minutes and no call in progress', () => {
    const quiet = agent({ activeAt: NOW - 3 * MIN })
    expect(isStuck(quiet, false, NOW)).toBe(true)
    expect(isStuck(quiet, true, NOW)).toBe(false)
    expect(isStuck(agent({ activeAt: NOW - MIN }), false, NOW)).toBe(false)
    expect(isStuck({ ...quiet, status: 'waiting' }, false, NOW)).toBe(false)
  })

  test('ended states are final', () => {
    expect(FINAL.has('completed') && FINAL.has('failed') && FINAL.has('killed') && FINAL.has('ended')).toBe(true)
    expect(FINAL.has('idle')).toBe(false)
  })
})

test('tool stats add up', () => {
  let s = countToolCall({}, 'Bash', 'ok', 100)
  s = countToolCall(s, 'Bash', 'err', 300)
  s = countToolCall(s, 'Read', 'deny', 5)
  expect(s.Bash).toEqual({ calls: 2, failed: 1, totalMs: 400, slowestMs: 300 })
  expect(s.Read).toEqual({ calls: 1, failed: 0, totalMs: 5, slowestMs: 5 })
})

test('short figures', () => {
  expect(tokens(950)).toBe('950')
  expect(tokens(41_200)).toBe('41k')
  expect(tokens(1_250_000)).toBe('1.3M')
  expect(percentOf(20, 200)).toBe(10)
  expect([usd(0), usd(0.002), usd(1.5)]).toEqual(['$0.00', '<$0.01', '$1.50'])
  expect(percentOf(20, undefined)).toBe(undefined)
})

describe('samples', () => {
  test('a reset starts the samples over', () => {
    expect(addSample([{ at: 1, percent: 80 }], { at: 2, percent: 3 })).toEqual([{ at: 2, percent: 3 }])
  })
  test('one sample a minute, the newest reading kept', () => {
    const list = addSample(addSample([{ at: 0, percent: 1 }], { at: MIN, percent: 2 }), { at: MIN + 5, percent: 3 })
    expect(list).toEqual([{ at: 0, percent: 1 }, { at: MIN + 5, percent: 3 }])
  })
  test('readings every few seconds still build a history', () => {
    let list: Sample[] = []
    for (let at = 0; at < 10 * MIN; at += 5000) list = addSample(list, { at, percent: at / MIN })
    expect(list.length).toBe(10)
  })
})

describe('forecast', () => {
  const window = (percentUsed: number): LimitWindow => ({
    kind: 'five_hour', percentUsed, resetsAt: NOW + 3 * HOUR, lengthMs: 5 * HOUR,
  })
  // 2 hours into the window at an even pace.
  const even = (percent: number): Sample[] =>
    Array.from({ length: 121 }, (_, i) => ({ at: NOW - (120 - i) * MIN, percent: (percent * i) / 120 }))

  test('an even pace reaches 100% where the line does', () => {
    // 50% in 2h, so the other 50% takes 2h more.
    const at = forecast(even(50), window(50), NOW)
    expect(Math.round(((at ?? 0) - NOW) / MIN)).toBe(120)
  })
  test('nothing used, nothing to forecast', () => {
    expect(forecast(even(0), window(0), NOW)).toBe(null)
  })
  test('a used-up window is out now', () => {
    expect(forecast(even(100), window(100), NOW)).toBe(NOW)
  })
  test('no samples never gives a broken number', () => {
    const at = forecast([], window(50), NOW)
    expect(at === null || Number.isFinite(at)).toBe(true)
  })
  test('a recent burst counts over the average', () => {
    // 20% to 50% in the last 30 minutes: the other 50% takes 50 minutes.
    const at = forecast([{ at: NOW - 30 * MIN, percent: 20 }, { at: NOW, percent: 50 }], window(50), NOW)
    expect(Math.round(((at ?? 0) - NOW) / MIN)).toBe(50)
  })
  test('too few samples fall back to the window average', () => {
    const at = forecast([{ at: NOW - 2 * MIN, percent: 20 }], window(50), NOW)
    expect(Math.round(((at ?? 0) - NOW) / MIN)).toBe(120)
  })
  test('a quiet half hour forecasts nothing', () => {
    expect(forecast([{ at: NOW - 20 * MIN, percent: 50 }], window(50), NOW)).toBe(null)
  })
  test('a reading older than half an hour still marks where it began', () => {
    expect(forecast([{ at: NOW - 40 * MIN, percent: 50 }], window(50), NOW)).toBe(null)
    const at = forecast([{ at: NOW - 40 * MIN, percent: 20 }, { at: NOW, percent: 50 }], window(50), NOW)
    expect(Math.round(((at ?? 0) - NOW) / MIN)).toBe(50)
  })
  test('one weekly percent in half an hour is no forecast', () => {
    const DAY = 24 * HOUR
    const weekly = { kind: 'seven_day', percentUsed: 1, resetsAt: NOW + 6 * DAY + 17 * HOUR }
    const samples = [{ at: NOW - 30 * MIN, percent: 0 }, { at: NOW, percent: 1 }]
    expect(runsOutAt(weekly, samples, NOW)).toBe(null)
  })
  test('the weekly limit goes by its average, not the last half hour', () => {
    // 60% in 3 days: the other 40% takes 2 days.
    const weekly = { kind: 'seven_day', percentUsed: 60, resetsAt: NOW + 96 * HOUR }
    const samples = [{ at: NOW - 30 * MIN, percent: 55 }, { at: NOW, percent: 60 }]
    expect(runsOutAt(weekly, samples, NOW)).toBe(NOW + 48 * HOUR)
  })
  test('a barely used limit is not forecast', () => {
    const limit = { kind: 'five_hour', percentUsed: 5, resetsAt: NOW + 290 * MIN }
    expect(runsOutAt(limit, [], NOW)).toBe(null)
  })
  test('only running out before the reset counts', () => {
    const limit = (percentUsed: number, left: number) => ({ kind: 'five_hour', percentUsed, resetsAt: NOW + left })
    expect(runsOutAt(limit(50, 3 * HOUR), [], NOW)).toBe(NOW + 2 * HOUR)
    expect(runsOutAt(limit(50, HOUR), [], NOW)).toBe(null)
    expect(runsOutAt(limit(50, -1), [], NOW)).toBe(null)
    expect(runsOutAt({ ...limit(50, HOUR), kind: 'spend_limit' }, [], NOW)).toBe(null)
  })
})

test('the call list is capped but keeps running calls', () => {
  const call = (i: number, state: 'run' | 'ok') => ({ id: String(i), tool: 'Bash', what: '', startedAt: i, state })
  const list = keepCalls([call(0, 'run'), ...Array.from({ length: 150 }, (_, i) => call(i + 1, 'ok'))])
  expect(list.length).toBe(100)
  expect(list[0]?.id).toBe('0')
  expect(list[99]?.id).toBe('150')
})

test('model ids are shortened', () => {
  expect(modelName('claude-haiku-5-5')).toBe('Haiku')
  expect(modelName('other-1')).toBe('other-1')
  expect(modelName(undefined)).toBe('')
})
