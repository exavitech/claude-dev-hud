import type { AgentInfo, On, SessionUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const MIN = 60_000
const NOW = 1_800_000_000_000
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const PANE = {
  plugin: 'dev-hud', component: 'Pane', requestId: 'dev-hud',
  props: {
    title: 'Dev HUD', isFocused: false, bodyColumns: 100, placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const

const info = (over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: 'a1', type: 'Explore', description: 'Find auth handlers', label: 'Reading auth middleware', kind: 'local_agent',
  status: 'running', taskStatus: 'running', startTime: NOW, cwd: '/', model: 'claude-haiku-5-5',
  contextWindowSize: 200_000, tokenCount: 41_000, tokenSamples: [], cost: { usd: 0.25 }, hasRow: true, ...over,
})

// Stands for the engine beneath the mod; a test changes `world` as it goes.
function engine(on: On) {
  const world = {
    agents: [] as AgentInfo[],
    usage: { startedAt: 1, context: { window: 1_000_000 }, rateLimits: [], cost: { usd: 1 } } as SessionUsage,
    isPaneShown: true,
    viewDeny: undefined as string | undefined,
    toasts: [] as string[],
    status: undefined as string | undefined,
    viewed: [] as unknown[],
    ran: 0,
  }
  const clock = mock.clock(on, { now: NOW })
  on('command.register', () => ({ value: { command: 'hud' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({
    value: world.isPaneShown
      ? [{ id: 'dev-hud', title: 'Dev HUD', isShown: true, isFocused: false, isPlaced: true }]
      : [],
  }))
  on('ui.toast', (_, e) => { world.toasts.push(String(e.text)); return { value: undefined } })
  on('ui.status', (_, e) => { world.status = e.text; return { value: undefined } })
  on('ui.view', (_, e) => { world.viewed.push(e.agentId); return { value: world.viewDeny ? { deny: world.viewDeny } : {} } })
  on('agent.list', () => ({ value: world.agents }))
  on('session.usage', () => ({ value: world.usage }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('tool.call', (_, e) => {
    world.ran++
    return e.tool === 'Bash' && e.command === 'bad' ? { result: {}, isError: true } : { result: { said: 'hello' } }
  })
  return { world, clock }
}

const start = ($: Engine) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const mount = ($: Engine) => $.ui.mount({ ...PANE, surface: 'terminal' })
type Ui = Awaited<ReturnType<typeof mount>>
const says = async (ui: Ui, text: string | RegExp) => (await ui.findAll({ type: 'Box', text })).length > 0

test('every tab draws on every surface', async ($, on) => {
  const { world, clock } = engine(on)
  world.agents = [info(), info({ id: 'a2', status: 'completed' })]
  await start($)
  await clock.advance(1000)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const [tab, words] of [['tools', /Files edited/], ['usage', /Prompt cache/], ['agents', /Recent calls/]] as const) {
      await ui.press({ key: `tab:${tab}` })
      expect((await ui.findAll({ type: 'Text', text: words })).length > 0).toBe(true)
    }
    await ui.unmount()
  }
})

test('totals go past 100 and count failures', async ($, on) => {
  engine(on)
  await start($)
  for (let i = 0; i < 120; i++) await $.tool.call({ tool: 'Bash', command: i < 3 ? 'bad' : 'ls' })
  const ui = await mount($)
  expect(await says(ui, /120 total · 3 failed/)).toBe(true)
  await ui.unmount()
})

test('a tool result passes through unchanged and runs once', async ($, on) => {
  const { world } = engine(on)
  const ran = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ran.result).toEqual({ said: 'hello' })
  expect(world.ran).toBe(1)
})

test('a failing HUD neither blocks nor repeats a tool', async ($, on) => {
  const { world } = engine(on)
  on('state.set', () => { throw new Error('no state') })
  const ran = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ran.result).toEqual({ said: 'hello' })
  expect(world.ran).toBe(1)
})

test('a finished agent keeps its name and its row once the engine drops it', async ($, on) => {
  const { world, clock } = engine(on)
  world.agents = [info()]
  await start($)
  await $.tool.call({ tool: 'Edit', file_path: '/root/site/a.php', old_string: 'a', new_string: 'b', agentId: 'a1' })
  world.agents = [info({ status: 'completed' })]
  await clock.advance(1000)
  world.agents = []
  await clock.advance(1000)
  const ui = await mount($)
  expect(await says(ui, /0 running · 1 done/)).toBe(true)
  expect(await says(ui, /\[Explore\]/)).toBe(true)
  await ui.press({ key: 'tab:tools' })
  expect(await says(ui, /1× ~\/site\/a\.php \[Explore\]/)).toBe(true)
  await ui.unmount()
  expect(world.toasts).toEqual(['Agent finished · Explore: Find auth handlers'])
})

test('pressing an agent opens its details, then its transcript', async ($, on) => {
  const { world, clock } = engine(on)
  world.agents = [info()]
  await start($)
  await clock.advance(1000)
  await $.turn.complete({
    agentId: 'a1', answer: 'Auth lives in auth.php', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't',
  })
  const ui = await mount($)
  expect((await ui.find({ key: 'agent:a1' }))?.text).toMatch(/Explore {2}1s {2}Haiku {2}41k {2}ctx 21% {2}0 calls/)
  expect(await says(ui, /Now: Reading/)).toBe(false)
  await ui.press({ key: 'agent:a1' })
  expect(await says(ui, /Now: Reading auth middleware/)).toBe(true)
  expect(await says(ui, /Answer: Auth lives in auth\.php/)).toBe(true)
  await ui.press({ key: 'view:a1' })
  expect(world.viewed).toEqual(['a1'])
  world.viewDeny = 'no agent holds the id'
  await ui.press({ key: 'view:a1' })
  expect(await says(ui, /Can't open it: no agent holds the id/)).toBe(true)
  await ui.press({ key: 'agent:a1' })
  expect(await says(ui, /Now: Reading/)).toBe(false)
  await ui.unmount()
})

test('a quiet agent is reported once', async ($, on) => {
  const { world, clock } = engine(on)
  world.agents = [info()]
  await start($)
  await clock.advance(5 * MIN)
  expect(world.toasts.length).toBe(1)
  expect(world.toasts[0]).toMatch(/maybe stuck/)
})

test('a failed agent is reported once', async ($, on) => {
  const { world, clock } = engine(on)
  world.agents = [info()]
  await start($)
  await clock.advance(1000)
  world.agents = [info({ status: 'failed' })]
  await clock.advance(3000)
  expect(world.toasts).toEqual(['Agent failed · Explore: Find auth handlers'])
})

test('a limit about to run out warns once and shows while the pane is closed', async ($, on) => {
  const { world, clock } = engine(on)
  world.isPaneShown = false
  // An hour in and 80% used: 15 minutes left, 4 hours to the reset.
  world.usage = {
    ...world.usage,
    rateLimits: [{ kind: 'five_hour', percentUsed: 80, resetsAt: new Date(NOW + 240 * MIN).toISOString() }],
  }
  world.agents = [info({ status: 'failed' })]
  await start($)
  await clock.advance(3000)
  expect(world.toasts.filter(t => /5-hour limit runs out in ~1[45]m/.test(t)).length).toBe(1)
  expect(world.status).toMatch(/^1 failed · 5-hour limit may run out in ~1[45]m\d+s \(resets in (4h00m|3h59m)\)/)
  world.isPaneShown = true
  await clock.advance(1000)
  expect(world.status).toBe(undefined)
})

test('the usage tab splits cost, and /clear starts the figures over', async ($, on) => {
  const { world, clock } = engine(on)
  world.agents = [info()]
  await start($)
  await clock.advance(1000)
  await $.turn.start({ text: 'go', turnId: 't' })
  world.usage = { ...world.usage, cost: { usd: 1.5 } }
  await $.turn.complete({
    answer: 'done', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't',
    usage: {
      input_tokens: 100, output_tokens: 900, cache_read_input_tokens: 1500, cache_creation_input_tokens: 400,
      model: 'claude-opus-5-6',
    },
  })
  const ui = await mount($)
  await ui.press({ key: 'tab:usage' })
  expect(await says(ui, /Session \$1\.50 · main chat \$1\.25 · agents \$0\.25/)).toBe(true)
  expect(await says(ui, /Last turn \$0\.50 .*2k in \(75% cached\) · 900 out/)).toBe(true)

  world.agents = []
  world.usage = { ...world.usage, startedAt: 2, cost: { usd: 0 } }
  await $.session.measure({ context: { window: 1 }, rateLimits: [], changed: ['cost'] })
  expect(await says(ui, /Last turn/)).toBe(false)
  await ui.press({ key: 'tab:agents' })
  expect(await says(ui, /none yet/)).toBe(true)
  await ui.unmount()
})

test('values 0.1 stored are declined', async ($, on) => {
  engine(on)
  on('state.get', () => ({ value: { value: [{ id: 'x', type: 'Old' }], version: 1 } }))
  const ui = await mount($)
  expect(await says(ui, /Agents none yet/)).toBe(true)
  await ui.unmount()
})
