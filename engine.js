import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { findReconciliationTargets } from './reconcile.js'
import {
  buildFtsText,
  charNgramVector,
  escapeRegex,
  estimateTokens,
  expandBilingualTerms,
  extractEntitiesAndSlots,
  extractQueryAnchors,
  makeId,
  normalizeWorkspace,
  nowIso,
  parseIsoTs,
  parseTemporalIntent,
  scopeMatches,
  tfidfCosine,
  tokenizeBilingual,
} from './text_utils.js'

const RELATIONAL_QUERY_CUES = [
  'who', 'owner', 'maintainer', 'review', 'reviewer', 'depends', 'dependency',
  'uses', 'which service', 'which team', 'chain', 'label', 'contact', 'downstream', 'upstream',
  '谁', '负责人', '维护', '审查', '评审', '依赖', '关联', '上游', '下游', '标签', '联系',
]

const TRIPLE_PATTERNS = [
  [/([A-Za-z0-9_.-]+)\s+(?:depends on|relies on|calls|uses|connects to)\s+([A-Za-z0-9_.-]+)/gi, 'depends_on', false],
  [/([A-Za-z0-9_.-]+)\s*(?:依赖|依靠|调用)\s*([A-Za-z0-9_.-]+)/gi, 'depends_on', false],
  [/([A-Za-z0-9_.-]+)\s+(?:is maintained by|maintained by|is owned by|owned by|lead is)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/gi, 'maintained_by', true],
  [/([A-Za-z0-9_.-]+)\s*(?:由|归)\s*(?:[^，。；,.;]{0,20}?)([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*(?:维护|负责|管理)/gi, 'maintained_by', true],
  [/([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+(?:maintains|owns|leads|manages)\s+([A-Za-z0-9_.-]+)/gi, 'maintains', false],
  [/([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+(?:prefers|requires|wants|uses|handles)\s+([^.,;]{2,55})/gi, 'prefers', false],
  [/(?:migrated|switched|moved|upgraded|changed)\s+(?:[a-zA-Z0-9 _-]{0,25}?)\s*from\s+`?([A-Za-z0-9_.:-]+)`?\s+to\s+`?([A-Za-z0-9_.:-]+)`?/gi, 'migrated_to', true],
  [/从\s*`?([A-Za-z0-9_.\u4e00-\u9fff-]+)`?\s*(?:迁移到|切换到|改为|换成|升级到)\s*`?([A-Za-z0-9_.\u4e00-\u9fff-]+)`?/gi, 'migrated_to', true],
  [/([A-Za-z0-9_.-]+)\s+(?:runs on|listens on)\s+(?:port\s+)?(\d{2,5})/gi, 'runs_on_port', true],
]

function classifyNetwork(text, kind) {
  if (kind === 'fact' || kind === 'preference' || kind === 'experience' || kind === 'mental_model') return kind
  if (kind === 'decision') return 'fact'
  const low = (text || '').toLowerCase()
  if (['prefer', 'always', 'never', 'rule', 'style', 'comment', '偏好', '习惯', '规范', '不要', '禁止', '回复'].some((w) => low.includes(w))) {
    return 'preference'
  }
  if (['error', 'fix', 'bug', 'fail', 'workaround', 'root cause', 'resolved', '报错', '修复', '故障', '排查', '解决'].some((w) => low.includes(w))) {
    return 'experience'
  }
  return 'fact'
}

function extractTriples(text, entities) {
  const triples = []
  for (const [pat, rel, isFunc] of TRIPLE_PATTERNS) {
    for (const m of (text || '').matchAll(pat)) {
      const src = m[1].replace(/^[ `.,;:]+|[ `.,;:]+$/g, '')
      const dst = m[2].replace(/^[ `.,;:]+|[ `.,;:]+$/g, '')
      if (src && dst && src.toLowerCase() !== dst.toLowerCase()) {
        triples.push([src, rel, dst, isFunc])
      }
    }
  }
  const uniq = entities.slice(0, 10)
  for (let i = 0; i < uniq.length; i++) {
    for (let j = i + 1; j < uniq.length; j++) {
      triples.push([uniq[i], 'co_occurs', uniq[j], false])
    }
  }
  return triples
}

export class HindsightHybridEngine {
  constructor(dataDir) {
    this.dataDir = dataDir
    mkdirSync(dataDir, { recursive: true })
    this.modelsDir = join(dataDir, 'mental_models')
    mkdirSync(this.modelsDir, { recursive: true })
    this.dbPath = join(dataDir, 'hindsight.db')
    this.db = new DatabaseSync(this.dbPath)
    this._initDb()
    this._vecCache = new Map()
    this._idfCache = null
    this._maxTs = null
    this._lastDataVersion = -1
    this._loadCache()
  }

  _syncIfChanged() {
    const dv = this.db.prepare('PRAGMA data_version').get().data_version
    if (dv !== this._lastDataVersion) {
      this._loadCache()
      this._lastDataVersion = dv
    }
  }

  _initDb() {
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        network TEXT NOT NULL,
        scope TEXT NOT NULL,
        text TEXT NOT NULL,
        fts_text TEXT NOT NULL,
        entities_json TEXT NOT NULL,
        slots_json TEXT NOT NULL,
        vec_json TEXT NOT NULL,
        valid_from TEXT NOT NULL,
        valid_to TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        supersedes_id TEXT DEFAULT '',
        superseded_by TEXT DEFAULT '',
        importance REAL DEFAULT 0.5,
        confidence REAL DEFAULT 0.85,
        reinforce_count INTEGER DEFAULT 1,
        access_count INTEGER DEFAULT 0,
        session_id TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mem_scope_status ON memories(scope, status);
      CREATE INDEX IF NOT EXISTS idx_mem_net ON memories(network, status);
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        id UNINDEXED,
        fts_text,
        raw_text,
        tokenize='unicode61'
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_trigram USING fts5(
        id UNINDEXED,
        raw_text,
        tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        norm_name TEXT NOT NULL UNIQUE,
        mention_count INTEGER DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS memory_entities (
        memory_id TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        PRIMARY KEY (memory_id, entity_id)
      );
      CREATE INDEX IF NOT EXISTS idx_me_ent ON memory_entities(entity_id);
      CREATE TABLE IF NOT EXISTS entity_edges (
        id TEXT PRIMARY KEY,
        src_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        dst_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        valid_from TEXT NOT NULL,
        valid_to TEXT DEFAULT '',
        is_functional INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_ee_src ON entity_edges(src_id);
      CREATE INDEX IF NOT EXISTS idx_ee_dst ON entity_edges(dst_id);
      CREATE TABLE IF NOT EXISTS mental_models (
        model_key TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source_ids_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
  }

  _loadCache() {
    this._vecCache.clear()
    let maxTs = null
    for (const r of this.db.prepare('SELECT id, vec_json, valid_from FROM memories').all()) {
      try {
        this._vecCache.set(r.id, JSON.parse(r.vec_json))
      } catch {
        this._vecCache.set(r.id, {})
      }
      const ts = parseIsoTs(r.valid_from)
      if (maxTs === null || ts > maxTs) maxTs = ts
    }
    this._maxTs = maxTs
    this._idfCache = null
    this._lastDataVersion = this.db.prepare('PRAGMA data_version').get().data_version
  }

  _getIdf() {
    if (this._idfCache) return this._idfCache
    const nDocs = Math.max(1, this._vecCache.size)
    const df = new Map()
    for (const vec of this._vecCache.values()) {
      for (const k of Object.keys(vec)) df.set(k, (df.get(k) || 0) + 1)
    }
    const idf = new Map()
    for (const [k, c] of df.entries()) idf.set(k, Math.log((nDocs + 1.0) / (c + 1.0)) + 1.0)
    this._idfCache = idf
    return idf
  }

  _upsertEntity(name) {
    const clean = name.trim()
    const norm = clean.toLowerCase().replace(/\s+/g, ' ')
    const row = this.db.prepare('SELECT id FROM entities WHERE norm_name = ?').get(norm)
    if (row) {
      this.db.prepare('UPDATE entities SET mention_count = mention_count + 1 WHERE id = ?').run(row.id)
      return row.id
    }
    const eid = makeId('he', norm)
    this.db.prepare('INSERT INTO entities (id, name, norm_name, mention_count) VALUES (?, ?, ?, 1)').run(eid, clean, norm)
    return eid
  }

  _reconcile(rid, network, scope, text, slots, vec, ts) {
    const rows = this.db.prepare("SELECT id, network, text, slots_json FROM memories WHERE scope = ? AND status = 'active'").all(scope)
    if (!rows.length) return ['add', []]
    const activeRows = rows.map((r) => ({
      id: r.id,
      kind: r.network,
      text: r.text,
      slots: JSON.parse(r.slots_json),
    }))
    const [action, targets] = findReconciliationTargets(text, network, slots, vec, activeRows, this._vecCache, this._getIdf())
    if (action === 'supersede' && targets.length) {
      const updMem = this.db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, superseded_by = ?, updated_at = ? WHERE id = ?")
      const updEdge = this.db.prepare("UPDATE entity_edges SET valid_to = ? WHERE memory_id = ? AND valid_to = ''")
      for (const tid of targets) {
        updMem.run(ts, rid, ts, tid)
        updEdge.run(ts, tid)
      }
    }
    return [action, targets]
  }

  retain(record) {
    this._syncIfChanged()
    const t0 = performance.now()
    const text = String(record.text || '').trim()
    if (!text) return { id: '', action: 'noop', latency_ms: 0 }
    const network = classifyNetwork(text, record.kind)
    const scope = normalizeWorkspace(record.scope || (network === 'preference' ? 'global' : 'global'))
    const ts = record.timestamp || nowIso()
    const rid = record.id || makeId('hs', text, ts)
    const sessionId = record.session_id || ''
    const importance = Number.isFinite(Number(record.importance))
      ? Number(record.importance)
      : (network === 'preference' ? 0.8 : 0.65)

    const [baseEntities, slots] = extractEntitiesAndSlots(text)
    const triples = extractTriples(text, baseEntities)
    const entSet = new Set(baseEntities)
    for (const [src, , dst] of triples) {
      if (src.length <= 42) entSet.add(src)
      if (dst.length <= 42) entSet.add(dst)
    }
    const entities = [...entSet].sort()
    const vec = charNgramVector(text, true)

    const [action, targets] = this._reconcile(rid, network, scope, text, slots, vec, ts)
    if (action === 'reinforce' && targets.length) {
      const tid = targets[0]
      this.db.prepare('UPDATE memories SET reinforce_count = reinforce_count + 1, confidence = MIN(1.0, confidence + 0.05), updated_at = ? WHERE id = ?').run(ts, tid)
      return { id: tid, network, scope, action: 'reinforce', superseded: [], latency_ms: Number((performance.now() - t0).toFixed(2)) }
    }

    const supersedesId = targets.length ? targets[0] : ''
    const ftsText = buildFtsText(text)
    this.db.prepare(`
      INSERT OR REPLACE INTO memories (
        id, network, scope, text, fts_text, entities_json, slots_json, vec_json,
        valid_from, valid_to, status, supersedes_id, superseded_by,
        importance, confidence, reinforce_count, access_count, session_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'active', ?, '', ?, 0.85, 1, 0, ?, ?, ?)
    `).run(
      rid, network, scope, text, ftsText,
      JSON.stringify(entities), JSON.stringify(slots), JSON.stringify(vec),
      ts, supersedesId, importance, sessionId, ts, ts,
    )

    this.db.prepare('DELETE FROM memories_fts WHERE id = ?').run(rid)
    this.db.prepare('INSERT INTO memories_fts (id, fts_text, raw_text) VALUES (?, ?, ?)').run(rid, ftsText, text)
    this.db.prepare('DELETE FROM memories_trigram WHERE id = ?').run(rid)
    this.db.prepare('INSERT INTO memories_trigram (id, raw_text) VALUES (?, ?)').run(rid, text)

    const entIds = new Map()
    const insMe = this.db.prepare('INSERT OR IGNORE INTO memory_entities (memory_id, entity_id) VALUES (?, ?)')
    for (const ent of entities) {
      const eid = this._upsertEntity(ent)
      entIds.set(ent.toLowerCase(), eid)
      insMe.run(rid, eid)
    }

    const updFuncEdge = this.db.prepare("UPDATE entity_edges SET valid_to = ? WHERE src_id = ? AND relation = ? AND scope = ? AND valid_to = '' AND dst_id != ?")
    const insEdge = this.db.prepare(`
      INSERT OR REPLACE INTO entity_edges (
        id, src_id, relation, dst_id, memory_id, scope, valid_from, valid_to, is_functional
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)
    `)
    for (const [src, rel, dst, isFunc] of triples) {
      const sId = entIds.get(src.toLowerCase()) || this._upsertEntity(src)
      const dId = entIds.get(dst.toLowerCase()) || this._upsertEntity(dst)
      if (isFunc) updFuncEdge.run(ts, sId, rel, scope, dId)
      const edgeId = makeId('hee', `${rid}:${sId}:${rel}:${dId}`)
      insEdge.run(edgeId, sId, rel, dId, rid, scope, ts, isFunc ? 1 : 0)
    }

    this._vecCache.set(rid, vec)
    this._idfCache = null
    const parsedTs = parseIsoTs(ts)
    if (this._maxTs === null || parsedTs > this._maxTs) this._maxTs = parsedTs

    return {
      id: rid,
      network,
      scope,
      action,
      superseded: targets,
      latency_ms: Number((performance.now() - t0).toFixed(2)),
    }
  }

  reflect() {
    const now = nowIso()
    let updated = 0

    const prefs = this.db.prepare(`
      SELECT id, text, importance, reinforce_count, updated_at
      FROM memories
      WHERE status = 'active' AND scope = 'global' AND network = 'preference'
      ORDER BY importance DESC, reinforce_count DESC, updated_at DESC
      LIMIT 10
    `).all()
    if (prefs.length) {
      const lines = ['# Core User Preferences & Rules', '', ...prefs.map((p) => `- ${p.text}`)]
      this._saveMentalModel('core_user_profile', 'global', 'Core User Preferences', lines.join('\n'), prefs.map((p) => p.id), now)
      updated++
    } else {
      this._deleteMentalModel('core_user_profile')
    }

    const scopes = this.db.prepare("SELECT DISTINCT scope FROM memories WHERE status = 'active' AND scope != 'global'").all().map((r) => r.scope)
    const activeWsKeys = new Set()
    for (const sc of scopes) {
      const rows = this.db.prepare(`
        SELECT id, network, text, importance, updated_at
        FROM memories
        WHERE status = 'active' AND scope = ?
        ORDER BY importance DESC, updated_at DESC
        LIMIT 10
      `).all(sc)
      if (!rows.length) continue
      const slug = sc.replace(/[^a-zA-Z0-9_-]+/g, '_')
      const mkey = `model_${slug}`
      activeWsKeys.add(mkey)
      const lines = [`# Workspace Mental Model: ${sc}`, '', ...rows.map((r) => `- [${r.network}] ${r.text}`)]
      this._saveMentalModel(mkey, sc, `Workspace ${sc}`, lines.join('\n'), rows.map((r) => r.id), now)
      updated++
    }

    for (const em of this.db.prepare('SELECT model_key FROM mental_models').all()) {
      if (em.model_key !== 'core_user_profile' && !activeWsKeys.has(em.model_key)) {
        this._deleteMentalModel(em.model_key)
      }
    }
    return { models_updated: updated }
  }

  _deleteMentalModel(key) {
    this.db.prepare('DELETE FROM mental_models WHERE model_key = ?').run(key)
    try {
      unlinkSync(join(this.modelsDir, `${key}.md`))
    } catch {
    }
  }

  _saveMentalModel(key, scope, title, content, sourceIds, ts) {
    this.db.prepare(`
      INSERT OR REPLACE INTO mental_models (model_key, scope, title, content, source_ids_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(key, scope, title, content, JSON.stringify(sourceIds), ts)
    try {
      writeFileSync(join(this.modelsDir, `${key}.md`), content + '\n', 'utf8')
    } catch {
    }
  }

  sessionStartContext(workspace = null, tokenBudget = 320) {
    const ws = workspace ? normalizeWorkspace(workspace) : null
    const rows = this.db.prepare('SELECT model_key, scope, content FROM mental_models ORDER BY scope ASC').all()
    const chunks = []
    let used = 0
    for (const r of rows) {
      if (r.scope !== 'global' && (!ws || r.scope !== ws)) continue
      for (const ln of r.content.split('\n').map((s) => s.trim()).filter(Boolean)) {
        const tok = estimateTokens(ln)
        if (used + tok > tokenBudget) break
        chunks.push(ln)
        used += tok
      }
    }
    if (!chunks.length) return { text: '', tokens: 0, lines: [] }
    const out = '[Mnemo Pre-Compiled Mental Models]\n' + chunks.join('\n')
    return { text: out, tokens: estimateTokens(out), lines: chunks }
  }

  _safeFtsQuery(tokens) {
    const cleaned = []
    for (const t of tokens.slice(0, 20)) {
      const safe = t.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '')
      if (safe.length >= 2) cleaned.push(`"${safe}"`)
    }
    return [...new Set(cleaned)].join(' OR ')
  }

  _trigramRanks(query, eligible) {
    const chunks = []
    for (const m of (query || '').matchAll(/[A-Za-z0-9_.-]{3,}|[\u4e00-\u9fff]{3,}/g)) {
      const val = m[0].replace(/"/g, '')
      if (val.length >= 3) chunks.push(`"${val}"`)
    }
    if (!chunks.length) return new Map()
    const q = [...new Set(chunks)].slice(0, 10).join(' OR ')
    const ranks = new Map()
    try {
      const rows = this.db.prepare('SELECT id, bm25(memories_trigram) AS s FROM memories_trigram WHERE memories_trigram MATCH ? ORDER BY s LIMIT 35').all(q)
      let idx = 1
      for (const r of rows) {
        if (eligible.has(r.id)) ranks.set(r.id, idx++)
      }
    } catch {
    }
    return ranks
  }

  _temporalScore(row, tempIntent) {
    const refTs = this._maxTs || Date.now()
    const rowTs = parseIsoTs(row.valid_from)
    const ageDays = Math.max(0, (refTs - rowTs) / 86400000)
    let score = 0
    if (tempIntent.isHistorical) {
      if (row.status === 'superseded' || row.valid_to) score += 0.65
      if (row.supersedes_id) score += 0.45
      const low = row.text.toLowerCase()
      if (['from ', 'previously', 'migrated', 'switched', '迁移', '之前', '切换'].some((m) => low.includes(m))) score += 0.25
    } else {
      const halfLife = (row.network === 'preference' || row.network === 'fact') ? 365.0 : 180.0
      const decay = Math.exp(-ageDays / halfLife)
      score += 0.35 * decay + 0.30 * Number(row.importance) + 0.08 * Math.min(5, Number(row.reinforce_count))
    }
    const dt = new Date(rowTs)
    const rYear = dt.getUTCFullYear()
    const rMonth = dt.getUTCMonth() + 1
    const rDay = dt.getUTCDate()
    const rQuarter = Math.floor((rMonth - 1) / 3) + 1
    for (const [yr, mo, day] of tempIntent.dates) {
      if (rYear === yr && rMonth === mo && (day === null || rDay === day)) score += 0.9
    }
    for (const [yr, q] of tempIntent.quarters) {
      if (rQuarter === q && (yr === null || rYear === yr)) score += 0.75
    }
    for (const mo of tempIntent.months) {
      if (rMonth === mo) score += 0.75
    }
    for (const snum of tempIntent.sessions) {
      if (row.session_id && new RegExp(`(?:^|[^0-9])0*${snum}$`).test(row.session_id)) score += 1.1
    }
    return score
  }

  _graphPprRanks(query, eligible, seedMemIds, seedWeights) {
    const qLow = (query || '').toLowerCase()
    const [qEnts] = extractEntitiesAndSlots(query)
    const qEntNorms = new Set(qEnts.map((e) => e.toLowerCase()))

    const entRows = this.db.prepare('SELECT id, norm_name, mention_count FROM entities').all()
    const entDeg = new Map(entRows.map((r) => [r.id, Math.max(1, r.mention_count)]))

    const directEntSeeds = new Map()
    for (const r of entRows) {
      const nm = r.norm_name
      if (nm.length >= 3 && (qLow.includes(nm) || qEntNorms.has(nm))) {
        const spec = 1.0 / Math.sqrt((entDeg.get(r.id) || 1) + 0.5)
        directEntSeeds.set(r.id, (directEntSeeds.get(r.id) || 0) + 1.5 * spec)
      }
    }

    const memToEnts = new Map()
    const entToMems = new Map()
    for (const r of this.db.prepare('SELECT memory_id, entity_id FROM memory_entities').all()) {
      if (!eligible.has(r.memory_id)) continue
      if (!memToEnts.has(r.memory_id)) memToEnts.set(r.memory_id, [])
      memToEnts.get(r.memory_id).push(r.entity_id)
      if (!entToMems.has(r.entity_id)) entToMems.set(r.entity_id, [])
      entToMems.get(r.entity_id).push(r.memory_id)
    }

    const seedEnts = new Map(directEntSeeds)
    for (let idx = 0; idx < Math.min(4, seedMemIds.length); idx++) {
      const mid = seedMemIds[idx]
      const sw = seedWeights.get(mid) ?? 0.55
      const decay = idx === 0 ? 1.0 : (0.55 / idx)
      for (const eid of memToEnts.get(mid) || []) {
        const deg = entDeg.get(eid) || 1
        if (deg > 25) continue
        const spec = 1.0 / Math.sqrt(deg + 0.5)
        seedEnts.set(eid, (seedEnts.get(eid) || 0) + 0.95 * decay * Math.max(0.35, sw) * spec)
      }
    }
    if (!seedEnts.size) return [new Map(), directEntSeeds]

    const adj = new Map()
    const pushAdj = (u, v, w) => {
      if (!adj.has(u)) adj.set(u, [])
      adj.get(u).push([v, w])
    }
    for (const er of this.db.prepare('SELECT src_id, dst_id, relation, memory_id FROM entity_edges').all()) {
      if (!eligible.has(er.memory_id)) continue
      const w = er.relation !== 'co_occurs' ? 1.35 : 0.35
      pushAdj(er.src_id, er.dst_id, w)
      pushAdj(er.dst_id, er.src_id, w)
    }

    let act = new Map(seedEnts)
    for (let step = 0; step < 2; step++) {
      const nxt = new Map()
      for (const [k, v] of seedEnts.entries()) nxt.set(k, v * 0.40)
      for (const [u, val] of act.entries()) {
        if (val < 0.01) continue
        const nbrs = adj.get(u)
        if (!nbrs || !nbrs.length) continue
        const norm = Math.sqrt(nbrs.length + 1.0)
        for (const [v, w] of nbrs) {
          nxt.set(v, (nxt.get(v) || 0) + 0.60 * val * w / norm)
        }
      }
      act = nxt
    }

    const memAct = new Map()
    for (const [eid, val] of act.entries()) {
      if (val < 0.01) continue
      const mems = entToMems.get(eid)
      if (!mems || !mems.length || mems.length > 30) continue
      const share = val / Math.sqrt(mems.length + 0.5)
      for (const mid of mems) memAct.set(mid, (memAct.get(mid) || 0) + share)
    }
    const sorted = [...memAct.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)
    const ranks = new Map(sorted.map(([mid], i) => [mid, i + 1]))
    return [ranks, directEntSeeds]
  }

  recall(query, { workspace = null, topK = 5, tokenBudget = 600, asOf = null } = {}) {
    this._syncIfChanged()
    const t0 = performance.now()
    const ws = workspace ? normalizeWorkspace(workspace) : null
    const tempIntent = parseTemporalIntent(query)
    const includeHist = tempIntent.isHistorical || Boolean(asOf)

    const allRows = this.db.prepare('SELECT * FROM memories').all()
    const eligible = new Map()
    for (const r of allRows) {
      if (ws && !scopeMatches(r.scope, ws)) continue
      if (asOf) {
        if (r.valid_from > asOf) continue
        if (r.valid_to && r.valid_to <= asOf) continue
      } else if (!includeHist && r.status !== 'active') {
        continue
      }
      eligible.set(r.id, r)
    }
    if (!eligible.size) {
      return { items: [], injected_text: '', tokens: 0, latency_ms: Number((performance.now() - t0).toFixed(2)), abstained: true }
    }

    const qTokens = expandBilingualTerms(query)
    const qRawTokens = new Set(tokenizeBilingual(query, true, false))
    const qVec = charNgramVector(query, true)
    const idf = this._getIdf()

    const bm25Ranks = new Map()
    const ftsQ = this._safeFtsQuery(qTokens)
    if (ftsQ) {
      try {
        const rows = this.db.prepare('SELECT id, bm25(memories_fts) AS s FROM memories_fts WHERE memories_fts MATCH ? ORDER BY s LIMIT 45').all(ftsQ)
        let rk = 1
        for (const r of rows) {
          if (eligible.has(r.id)) bm25Ranks.set(r.id, rk++)
        }
      } catch {
      }
    }

    const triRanks = this._trigramRanks(query, eligible)
    const arm1Comb = new Map()
    for (const mid of new Set([...bm25Ranks.keys(), ...triRanks.keys()])) {
      let s = 0
      if (bm25Ranks.has(mid)) s += 1.0 / (20.0 + bm25Ranks.get(mid))
      if (triRanks.has(mid)) s += 0.65 / (20.0 + triRanks.get(mid))
      arm1Comb.set(mid, s)
    }
    const arm1Ranks = new Map([...arm1Comb.entries()].sort((a, b) => b[1] - a[1]).map(([mid], i) => [mid, i + 1]))

    const cosScores = new Map()
    for (const mid of eligible.keys()) {
      const cos = tfidfCosine(qVec, this._vecCache.get(mid) || {}, idf)
      if (cos > 0.02) cosScores.set(mid, cos)
    }
    const arm2Ranks = new Map([...cosScores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 45).map(([mid], i) => [mid, i + 1]))

    const seedScored = [...new Set([...arm1Ranks.keys(), ...arm2Ranks.keys()])]
      .map((m) => [m, (cosScores.get(m) || 0) + (arm1Ranks.has(m) ? 0.28 : 0)])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
    const seedMids = seedScored.map(([m]) => m)
    const seedWeights = new Map(seedScored)
    const [arm3Ranks, directEntSeeds] = this._graphPprRanks(query, eligible, seedMids, seedWeights)

    const tempRaw = [...eligible.entries()].map(([mid, r]) => [mid, this._temporalScore(r, tempIntent)])
    tempRaw.sort((a, b) => b[1] - a[1])
    const arm4Ranks = new Map(tempRaw.slice(0, 45).map(([mid], i) => [mid, i + 1]))

    const qLow = (query || '').toLowerCase()
    const isRelational = RELATIONAL_QUERY_CUES.some((c) => qLow.includes(c))
    const w1 = 1.45
    const w2 = 1.65
    const w3 = isRelational ? 1.35 : 0.72
    const w4 = tempIntent.isHistorical ? 1.15 : 0.20
    const rrfK = 26.0

    const candIds = new Set([...arm1Ranks.keys(), ...arm2Ranks.keys(), ...arm3Ranks.keys()])
    if (tempIntent.isHistorical && (tempIntent.dates.length || tempIntent.months.length || tempIntent.quarters.length || tempIntent.sessions.length)) {
      for (const mid of [...arm4Ranks.keys()].slice(0, 15)) candIds.add(mid)
    }

    const lineageBoost = new Map()
    if (tempIntent.isHistorical) {
      const topHistSeeds = [...candIds]
        .sort((a, b) => ((cosScores.get(b) || 0) + (arm1Ranks.has(b) ? 0.25 : 0)) - ((cosScores.get(a) || 0) + (arm1Ranks.has(a) ? 0.25 : 0)))
        .slice(0, 6)
      for (let idxS = 0; idxS < topHistSeeds.length; idxS++) {
        let curId = topHistSeeds[idxS]
        let depth = 0
        while (eligible.has(curId) && depth < 3) {
          const predId = eligible.get(curId).supersedes_id
          if (!predId || !eligible.has(predId)) break
          candIds.add(predId)
          const bonus = (0.095 / (1.0 + 0.35 * idxS)) * (0.85 ** depth)
          if (bonus > (lineageBoost.get(predId) || 0)) lineageBoost.set(predId, bonus)
          curId = predId
          depth++
        }
      }
    }

    const directCands = new Set([...arm1Ranks.keys(), ...arm2Ranks.keys()])
    let maxCos = 0
    for (const m of directCands) {
      const c = cosScores.get(m) || 0
      if (c > maxCos) maxCos = c
    }
    const topDirect = [...directCands].sort((a, b) => (cosScores.get(b) || 0) - (cosScores.get(a) || 0)).slice(0, 15)
    let maxLexOv = 0
    for (const m of topDirect) {
      const mToks = new Set(expandBilingualTerms(eligible.get(m).text))
      if (qRawTokens.size) {
        let inter = 0
        for (const qt of qRawTokens) if (mToks.has(qt)) inter++
        const ov = inter / qRawTokens.size
        if (ov > maxLexOv) maxLexOv = ov
      }
    }
    const anchors = extractQueryAnchors(query)
    if (anchors.length) {
      const corpusBlob = topDirect.map((m) => `${eligible.get(m).text} ${eligible.get(m).fts_text}`.toLowerCase()).join(' ')
      let anchorHits = 0
      for (const anc of anchors) {
        const re = new RegExp(`(?:^|\\b|[^a-z0-9])${escapeRegex(anc)}(?:\\b|$|[^a-z0-9])`)
        if (re.test(corpusBlob)) anchorHits++
      }
      const hitRatio = anchorHits / anchors.length
      if ((anchorHits === 0 && maxCos < 0.45) || (anchors.length >= 2 && hitRatio < 0.35 && maxCos < 0.42)) {
        return { items: [], injected_text: '', tokens: 0, latency_ms: Number((performance.now() - t0).toFixed(2)), abstained: true }
      }
    }
    const hasStrongEnt = [...directEntSeeds.values()].some((v) => v >= 0.45)
    const hasTimeAnchor = Boolean(tempIntent.dates.length || tempIntent.sessions.length)
    if (maxCos < 0.16 && maxLexOv < 0.25 && !hasStrongEnt && !hasTimeAnchor) {
      return { items: [], injected_text: '', tokens: 0, latency_ms: Number((performance.now() - t0).toFixed(2)), abstained: true }
    }

    const fused = []
    for (const mid of candIds) {
      const r = eligible.get(mid)
      let rrf = 0
      if (arm1Ranks.has(mid)) rrf += w1 / (rrfK + arm1Ranks.get(mid))
      if (arm2Ranks.has(mid)) rrf += w2 / (rrfK + arm2Ranks.get(mid))
      if (arm3Ranks.has(mid)) rrf += w3 / (rrfK + arm3Ranks.get(mid))
      if (arm4Ranks.has(mid) && (arm1Ranks.has(mid) || arm2Ranks.has(mid) || arm3Ranks.has(mid) || tempIntent.isHistorical)) {
        rrf += w4 / (rrfK + arm4Ranks.get(mid))
      }
      const cos = cosScores.get(mid) || 0
      rrf += 0.065 * cos
      rrf += lineageBoost.get(mid) || 0
      if (tempIntent.isHistorical && (r.status === 'superseded' || r.supersedes_id)) rrf += 0.022
      if (r.scope !== 'global' && ws && r.scope === ws && cos >= 0.15) rrf += 0.002

      fused.push({
        id: mid,
        text: r.text,
        scope: r.scope,
        kind: r.network,
        timestamp: r.valid_from,
        valid_to: r.valid_to,
        score: Number(rrf.toFixed(5)),
        is_superseded: r.status !== 'active',
      })
    }
    fused.sort((a, b) => (b.score - a.score) || b.timestamp.localeCompare(a.timestamp))

    const picked = []
    let usedTokens = 0
    for (const item of fused) {
      if (picked.length >= topK) break
      if (picked.length) {
        const vI = this._vecCache.get(item.id) || {}
        let tooClose = false
        for (const prev of picked) {
          if (item.is_superseded !== prev.is_superseded) continue
          const vP = this._vecCache.get(prev.id) || {}
          if (tfidfCosine(vI, vP, idf) > 0.80) {
            tooClose = true
            break
          }
        }
        if (tooClose) continue
      }
      const tok = estimateTokens(item.text) + 12
      if (picked.length && usedTokens + tok > tokenBudget) break
      picked.push(item)
      usedTokens += tok
    }

    if (picked.length) {
      const updAcc = this.db.prepare('UPDATE memories SET access_count = access_count + 1 WHERE id = ?')
      for (const p of picked) updAcc.run(p.id)
    }

    const injected = picked.length
      ? ['[Mnemo Memory Recall]', ...picked.map((p) => `- [${p.kind} | ${p.is_superseded ? 'historical/superseded' : 'active'} | ${p.timestamp.slice(0, 10)}] ${p.text}`)].join('\n')
      : ''

    return {
      items: picked,
      injected_text: injected,
      tokens: estimateTokens(injected),
      latency_ms: Number((performance.now() - t0).toFixed(2)),
      abstained: picked.length === 0,
    }
  }

  timeline(query, { workspace = null, topK = 8 } = {}) {
    this._syncIfChanged()
    const ws = workspace ? normalizeWorkspace(workspace) : null
    const qVec = charNgramVector(query, true)
    const idf = this._getIdf()
    const rows = this.db.prepare('SELECT * FROM memories ORDER BY valid_from ASC').all()
    const hits = []
    for (const r of rows) {
      if (ws && !scopeMatches(r.scope, ws)) continue
      const cos = tfidfCosine(qVec, this._vecCache.get(r.id) || {}, idf)
      if (cos >= 0.14) {
        hits.push({
          id: r.id,
          network: r.network,
          scope: r.scope,
          status: r.status,
          valid_from: r.valid_from,
          valid_to: r.valid_to,
          text: r.text,
          score: Number(cos.toFixed(4)),
        })
      }
    }
    hits.sort((a, b) => a.valid_from.localeCompare(b.valid_from))
    return hits.slice(0, topK)
  }

  list({ workspace = null, allWorkspaces = false, status = 'active', kind = null, limit = 25 } = {}) {
    const ws = (!allWorkspaces && workspace) ? normalizeWorkspace(workspace) : null
    const rows = this.db.prepare('SELECT id, network, scope, status, valid_from, valid_to, importance, text FROM memories ORDER BY updated_at DESC').all()
    const out = []
    for (const r of rows) {
      if (ws && !scopeMatches(r.scope, ws)) continue
      if (status !== 'all' && r.status !== status) continue
      if (kind && r.network !== kind) continue
      out.push(r)
      if (out.length >= limit) break
    }
    return out
  }

  forget(recordId) {
    const existing = this.db.prepare('SELECT id FROM memories WHERE id = ?').get(recordId)
    if (!existing) return false
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(recordId)
    this.db.prepare('DELETE FROM memories_fts WHERE id = ?').run(recordId)
    this.db.prepare('DELETE FROM memories_trigram WHERE id = ?').run(recordId)
    this.db.prepare('DELETE FROM memory_entities WHERE memory_id = ?').run(recordId)
    this.db.prepare('DELETE FROM entity_edges WHERE memory_id = ?').run(recordId)
    this._vecCache.delete(recordId)
    this._idfCache = null
    return true
  }

  stats() {
    const active = this.db.prepare("SELECT COUNT(*) AS c FROM memories WHERE status = 'active'").get().c
    const superseded = this.db.prepare("SELECT COUNT(*) AS c FROM memories WHERE status = 'superseded'").get().c
    const entities = this.db.prepare('SELECT COUNT(*) AS c FROM entities').get().c
    const edges = this.db.prepare('SELECT COUNT(*) AS c FROM entity_edges').get().c
    const mental_models = this.db.prepare('SELECT COUNT(*) AS c FROM mental_models').get().c
    return {
      engine: 'dsh-mnemo:hindsight_hybrid',
      db_path: this.dbPath,
      active_memories: active,
      superseded_memories: superseded,
      entities,
      edges,
      mental_models,
    }
  }

  close() {
    this.db.close()
  }
}
