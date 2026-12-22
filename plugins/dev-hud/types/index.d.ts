export type CallState = 'run' | 'ok' | 'err' | 'deny'
export type Call = {
  id: string
  tool: string
  what: string
  agentId?: string
  startedAt: number
  endedAt?: number
  state: CallState
}

/** `ended`: the engine dropped the agent before we saw how it finished. */
export type AgentState = 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed' | 'ended'

/** One reading of an agent, as the engine lists it. */
export type AgentSeen = {
  id: string
  type: string
  description: string
  label: string
  status: AgentState
  startedAt: number
  tokens: number
  window?: number
  model?: string
  usd?: number
  parentId?: string
}

/** An agent as the HUD keeps it, after the engine has dropped it too. */
export type Agent = AgentSeen & {
  /** When its tokens last changed or it last called a tool. */
  activeAt: number
  endedAt?: number
  calls?: number
  answer?: string
}

export type ToolStat = { calls: number; failed: number; totalMs: number; slowestMs: number }

/** A limit's fill at one moment. Times are milliseconds since the epoch. */
export type Sample = { at: number; percent: number }
export type LimitWindow = { kind: string; percentUsed: number; resetsAt: number; lengthMs: number }
export type Limit = { kind: string; percentUsed: number; resetsAt?: number }

export type FileEdits = { edits: number; by: string[] }

/** Costs are Claude Code's estimates in US dollars, not a bill. */
export type Usage = {
  /** When the session began; `/clear` moves it and starts the figures over. */
  startedAt?: number
  usd?: number
  limits: Limit[]
  samples: Record<string, Sample[]>
  cache?: { expiresAt?: number; ttl: string; miss?: string }
  turnStartUsd?: number
  lastTurn?: { usd?: number; input: number; output: number; cached: number }
}

export type Tab = 'agents' | 'tools' | 'usage'
export type View = { tab: Tab; open?: string; isAll?: boolean; note?: string }

declare module 'claude-code' {
  interface PluginState {
    'dev-hud': {
      calls: Shaped<Call[]>; agents: Shaped<Agent[]>; tick: number
      tools: Shaped<Record<string, ToolStat>>; files: Shaped<Record<string, FileEdits>>
      usage: Shaped<Usage>; view: Shaped<View>
    }
  }
}
