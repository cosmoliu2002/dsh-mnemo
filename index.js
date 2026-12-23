import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { HindsightHybridEngine } from './engine.js'
import { normalizeWorkspace } from './text_utils.js'

export const name = 'dsh-mnemo'
export const inject = ['tools', 'systemPrompt']

const GUIDE_TEXT = [
  'Long-term cross-session memory (Mnemo) is active in this harness.',
  '- Relevant Mental Models and 4-way RRF memories for the current workspace and global scope are automatically injected before user turns; rely on them directly when present without redundant tool calls.',
  '- Call `memory_retain` to save durable facts, user preferences (`scope: "global"`), architecture decisions/migrations (naming both old and new values when something changed, e.g. "switched cache from Redis 7.0 on port 6379 to Valkey 8.0 on port 6380"), multi-hop service/owner relationships, and verified debugging fixes. Never store plaintext secrets or tokens.',
  '- Call `memory_recall` or `memory_timeline` for deep multi-hop lookups, historical evolution, or point-in-time queries. Scope is strictly limited to `global + current workspace` unless `all_workspaces: true` is explicitly requested by the user.',
  '- If neither injected memory nor `memory_recall` contains a requested fact for the current workspace, honestly state you have no record rather than guessing or leaking another workspace.',
].join('\n')

function resolveDataDir(raw) {
  if (typeof raw === 'string' && raw.trim()) {
    const p = raw.trim()
    return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'mnemo')
}

function workspaceOfAgent(agent) {
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.length > 0 ? normalizeWorkspace(cwd) : 'global'
}

function sessionIdOfAgent(agent) {
  const id = agent?.session?.header?.id
  return typeof id === 'string' && id.length > 0 ? id : 'default'
}

function extractUserText(userMsgs) {
  const parts = []
  for (const m of userMsgs) {
    for (const b of m.content || []) {
      if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        parts.push(b.text.trim())
      }
    }
  }
  return parts.join('\n').trim()
}

function makeInjectedMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({
      kind: 'dsh-mnemo-recall',
      speaker: Object.freeze({ role: 'none' }),
    }),
  })
}

function makeTool(def) {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: def.execute,
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = {
    dataDir: resolveDataDir(rawConfig?.dataDir),
    autoInject: rawConfig?.autoInject !== false,
    topK: Number.isInteger(rawConfig?.topK) && rawConfig.topK > 0 ? rawConfig.topK : 5,
    recallTokenBudget: Number.isInteger(rawConfig?.recallTokenBudget) && rawConfig.recallTokenBudget > 0 ? rawConfig.recallTokenBudget : 600,
    mentalModelTokenBudget: Number.isInteger(rawConfig?.mentalModelTokenBudget) && rawConfig.mentalModelTokenBudget > 0 ? rawConfig.mentalModelTokenBudget : 320,
  }

  const engine = new HindsightHybridEngine(config.dataDir)
  let dirty = false
  const sessionState = new Map()

  ctx.effect(() => () => {
    try {
      if (dirty) engine.reflect()
    } catch {
    }
    try {
      engine.close()
    } catch {
    }
  })

  ctx.systemPrompt.section({
    name: 'dsh-mnemo:guide',
    order: 220,
    text: GUIDE_TEXT,
    interpolate: false,
    retirement: 'Long-term memory (Mnemo) is no longer active.',
  })

  if (config.autoInject) {
    ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || signal?.aborted) return decision
      if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision
      const userMsgs = decision.messages.filter((m) => m?.source?.kind === 'user')
      if (!userMsgs.length) return decision

      try {
        const sid = sessionIdOfAgent(agent)
        const ws = workspaceOfAgent(agent)
        let st = sessionState.get(sid)
        if (!st) {
          st = { mentalModelSent: false, injectedIds: new Set(), emittedLines: [] }
          sessionState.set(sid, st)
          if (sessionState.size > 64) {
            const firstKey = sessionState.keys().next().value
            if (firstKey) sessionState.delete(firstKey)
          }
        }

        const blocks = []
        if (!st.mentalModelSent) {
          if (dirty) {
            engine.reflect()
            dirty = false
          }
          const mm = engine.sessionStartContext(ws, config.mentalModelTokenBudget)
          if (mm.text) {
            blocks.push(mm.text)
            st.emittedLines.push(...(mm.lines || []))
          }
          st.mentalModelSent = true
        }

        const queryText = extractUserText(userMsgs)
        if (queryText.length >= 3) {
          const res = engine.recall(queryText, {
            workspace: ws,
            topK: config.topK,
            tokenBudget: config.recallTokenBudget,
          })
          if (res.items.length && !res.abstained) {
            const fresh = res.items.filter((it) => !st.injectedIds.has(it.id) && !st.emittedLines.some((ln) => ln.includes(it.text)))
            if (fresh.length) {
              const lines = [
                '[Mnemo Memory Recall]',
                ...fresh.map((p) => `- [${p.kind} | ${p.is_superseded ? 'historical/superseded' : 'active'} | ${p.timestamp.slice(0, 10)}] ${p.text}`),
              ]
              blocks.push(lines.join('\n'))
              for (const it of fresh) st.injectedIds.add(it.id)
            }
          }
        }

        if (!blocks.length) return decision
        const injected = makeInjectedMessage(blocks.join('\n\n'))
        const rewritten = [...decision.messages]
        const firstUserIdx = rewritten.indexOf(userMsgs[0])
        rewritten.splice(Math.max(0, firstUserIdx), 0, injected)
        return { ...decision, messages: rewritten }
      } catch {
        return decision
      }
    })
  }

  ctx.on('tools/result', (payload) => {
    try {
      if (!payload?.isError) return
      const tname = String(payload?.name || '')
      if (!tname.includes('bash') && !tname.includes('shell')) return
      const ws = workspaceOfAgent(payload?.agent)
      const cmd = String(payload?.arguments?.command || payload?.arguments?.CommandLine || '').slice(0, 200)
      const err = String(payload?.error?.message || '').slice(0, 240)
      if (cmd || err) {
        appendFileSync(join(config.dataDir, 'recent_tool_errors.jsonl'), JSON.stringify({ workspace: ws, cmd, error: err }) + '\n', 'utf8')
      }
    } catch {
    }
  })

  ctx.on('agent/turn-stopping', async () => {
    if (!dirty) return
    try {
      engine.reflect()
      dirty = false
    } catch {
    }
  })

  ctx.tools.register(makeTool({
    name: 'memory_retain',
    description: 'Store a durable fact, user preference, architectural decision/migration, or verified debugging fix into Mnemo long-term memory. Automatically deduplicates and bi-temporally supersedes conflicting facts while preserving historical versions.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Concise, self-contained memory statement. When recording a migration or change, mention both old and new values.' },
        kind: { type: 'string', enum: ['fact', 'preference', 'experience', 'decision'], description: 'Memory category.' },
        scope: { type: 'string', description: 'Use "global" for cross-project preferences/rules, or omit to bind to the current workspace.' },
        importance: { type: 'number', description: 'Importance score from 0.0 to 1.0.' },
        timestamp: { type: 'string', description: 'Optional ISO-8601 date/timestamp when the event occurred (e.g. "2026-03-08T15:00:00Z").' },
      },
    },
    async execute(args, exec) {
      const ws = workspaceOfAgent(exec?.agent)
      const sid = sessionIdOfAgent(exec?.agent)
      const kind = args.kind || undefined
      let scope = args.scope
      if (!scope) scope = kind === 'preference' ? 'global' : ws
      const res = engine.retain({
        text: args.text,
        kind,
        scope,
        importance: args.importance,
        timestamp: args.timestamp,
        session_id: sid,
      })
      dirty = true
      return res
    },
  }))

  ctx.tools.register(makeTool({
    name: 'memory_recall',
    description: 'Recall relevant memories using 4-way RRF (bilingual BM25+trigram, IDF cosine, 2-hop entity PPR graph, bi-temporal lineage) with calibrated abstention. Scoped strictly to global + current workspace unless all_workspaces is true.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Natural language query in English or Chinese.' },
        top_k: { type: 'integer', description: 'Maximum results to return (default 5).' },
        as_of: { type: 'string', description: 'Optional ISO timestamp for point-in-time historical lookup.' },
        all_workspaces: { type: 'boolean', description: 'Only set true when the user explicitly asks across all workspaces.' },
      },
    },
    async execute(args, exec) {
      const ws = args.all_workspaces ? null : workspaceOfAgent(exec?.agent)
      return engine.recall(args.query, {
        workspace: ws,
        topK: args.top_k || config.topK,
        tokenBudget: config.recallTokenBudget,
        asOf: args.as_of || null,
      })
    },
  }))

  ctx.tools.register(makeTool({
    name: 'memory_timeline',
    description: 'Inspect chronological bi-temporal evolution (both active and superseded historical records) matching a topic or entity in the current workspace and global scope.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Topic, component, or entity to trace over time.' },
        top_k: { type: 'integer', description: 'Max timeline entries (default 8).' },
        all_workspaces: { type: 'boolean', description: 'Search across all workspaces.' },
      },
    },
    async execute(args, exec) {
      const ws = args.all_workspaces ? null : workspaceOfAgent(exec?.agent)
      const entries = engine.timeline(args.query, { workspace: ws, topK: args.top_k || 8 })
      return { workspace: ws || 'all', count: entries.length, timeline: entries }
    },
  }))

  ctx.tools.register(makeTool({
    name: 'memory_reflect',
    description: 'Consolidate active memories into pre-compiled Mental Models and refresh readable Markdown mirrors.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    async execute() {
      const res = engine.reflect()
      dirty = false
      return res
    },
  }))

  ctx.tools.register(makeTool({
    name: 'memory_list',
    description: 'List stored memories filtered by status (active/superseded/all) and kind.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['active', 'superseded', 'all'] },
        kind: { type: 'string', enum: ['fact', 'preference', 'experience'] },
        all_workspaces: { type: 'boolean' },
        limit: { type: 'integer' },
      },
    },
    async execute(args, exec) {
      const ws = workspaceOfAgent(exec?.agent)
      const memories = engine.list({
        workspace: ws,
        allWorkspaces: Boolean(args.all_workspaces),
        status: args.status || 'active',
        kind: args.kind || null,
        limit: args.limit || 25,
      })
      return { workspace: args.all_workspaces ? 'all' : ws, count: memories.length, memories }
    },
  }))

  ctx.tools.register(makeTool({
    name: 'memory_forget',
    description: 'Permanently delete an incorrect or obsolete memory record by ID.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Memory ID to delete.' },
      },
    },
    async execute(args) {
      const deleted = engine.forget(args.id)
      if (deleted) dirty = true
      return { id: args.id, deleted }
    },
  }))

  ctx.tools.register(makeTool({
    name: 'memory_status',
    description: 'Inspect Mnemo memory bank counts (active, superseded, entities, edges, mental models) and current workspace.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    async execute(_args, exec) {
      return { current_workspace: workspaceOfAgent(exec?.agent), ...engine.stats() }
    },
  }))
}
