import { createHash } from 'node:crypto'
import { basename } from 'node:path'

export const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'as', 'it',
  'this', 'that', 'these', 'those', 'and', 'or', 'but', 'not', 'no', 'if',
  'then', 'so', 'do', 'does', 'did', 'we', 'i', 'you', 'they', 'he', 'she',
  'our', 'my', 'your', 'their', 'what', 'which', 'who', 'how', 'when',
  'where', 'why', 'can', 'could', 'should', 'would', 'will', 'about',
  'into', 'over', 'after', 'before', 'between', 'through', 'during', 'have',
  'has', 'had', 'use', 'using', 'used', 'need', 'want', 'please', 'tell',
  'me', 'currently', 'now', '的', '了', '在', '是', '我', '我们', '你', '他',
  '她', '它', '这', '那', '有', '和', '与', '或', '不', '也', '都', '就',
  '要', '会', '可以', '请问', '一下', '什么', '怎么', '哪个', '哪些', '吗',
  '呢', '吧', '啊', '里', '中', '上', '下', '对', '把', '被', '让', '给',
])

export const BILINGUAL_CONCEPT_MAP = {
  '数据库': ['database', 'db', 'sql', 'postgres', 'mysql', 'sqlite'],
  '缓存': ['cache', 'redis', 'valkey', 'memcached'],
  '端口': ['port', 'listen', 'endpoint'],
  '构建': ['build', 'compile', 'make', 'ninja', 'hb', 'gn'],
  '编译': ['build', 'compile', 'compiler'],
  '测试': ['test', 'pytest', 'unittest', 'tdd', 'jest', 'vitest'],
  '部署': ['deploy', 'deployment', 'release', 'rollout', 'k8s', 'docker'],
  '认证': ['auth', 'authentication', 'oauth', 'jwt', 'token', 'login', 'sso'],
  '鉴权': ['auth', 'authorization', 'rbac', 'permission', 'acl'],
  '密钥': ['key', 'secret', 'token', 'keychain', 'credential'],
  '日志': ['log', 'logging', 'trace', 'audit'],
  '报错': ['error', 'exception', 'fail', 'failure', 'bug', 'crash'],
  '错误': ['error', 'exception', 'fail', 'bug'],
  '修复': ['fix', 'patch', 'resolve', 'workaround', 'solution'],
  '解决': ['fix', 'resolve', 'solution'],
  '偏好': ['preference', 'prefer', 'style', 'convention', 'habit'],
  '习惯': ['preference', 'prefer', 'habit', 'workflow'],
  '规范': ['convention', 'standard', 'rule', 'guideline', 'lint'],
  '注释': ['comment', 'comments', 'docstring'],
  '包管理': ['package', 'manager', 'npm', 'pnpm', 'yarn', 'uv', 'pip'],
  '依赖': ['dependency', 'depends', 'package', 'module'],
  '负责人': ['owner', 'maintainer', 'lead', 'reviewer'],
  '维护': ['maintainer', 'owner', 'maintain'],
  '审查': ['review', 'reviewer', 'pr', 'audit'],
  '分支': ['branch', 'git', 'main', 'master', 'release'],
  '提交': ['commit', 'push', 'pr', 'dco', 'signed-off-by'],
  '浅克隆': ['shallow', 'unshallow', 'clone', 'git'],
  '门禁': ['ci', 'gate', 'pipeline', 'build', 'check'],
  '静态检查': ['static-check', 'lint', 'linter', 'check'],
  '性能': ['performance', 'latency', 'p95', 'throughput', 'benchmark'],
  '延迟': ['latency', 'p95', 'timeout', 'slow'],
  '监控': ['monitoring', 'metrics', 'prometheus', 'grafana', 'alert'],
  '告警': ['alert', 'alerting', 'pagerduty', 'slack', 'webhook'],
  '队列': ['queue', 'kafka', 'rabbitmq', 'nats', 'broker', 'worker'],
  '消息': ['message', 'queue', 'kafka', 'nats', 'event'],
  '存储': ['storage', 's3', 'minio', 'bucket', 'disk', 'db'],
  '迁移': ['migrate', 'migration', 'switch', 'moved', 'replaced'],
  '切换': ['switch', 'migrate', 'changed', 'replaced'],
  '之前': ['before', 'previously', 'formerly', 'old', 'prior'],
  '以前': ['before', 'previously', 'formerly', 'old', 'prior'],
  '曾经': ['before', 'previously', 'formerly', 'originally'],
  '原来': ['originally', 'previously', 'formerly', 'before'],
  '现在': ['currently', 'now', 'latest', 'active'],
  '目前': ['currently', 'now', 'latest', 'active'],
  '最新': ['latest', 'current', 'newest', 'recent'],
  '上次': ['last', 'previous', 'recent'],
  '语言': ['language', 'reply', 'chinese', 'english', 'rust', 'python', 'go', 'typescript'],
  '框架': ['framework', 'fastapi', 'nextjs', 'react', 'django', 'gin'],
  '接口': ['api', 'endpoint', 'rpc', 'grpc', 'rest', 'graphql'],
  '服务': ['service', 'server', 'microservice', 'daemon'],
  '前端': ['frontend', 'ui', 'web', 'react', 'vue', 'nextjs'],
  '后端': ['backend', 'server', 'api', 'service'],
  '容器': ['container', 'docker', 'podman', 'k8s', 'kubernetes'],
  '文档': ['doc', 'docs', 'markdown', 'spec', 'readme'],
  '网络': ['network', 'proxy', 'vpn', 'dns', 'tls', 'https'],
  '代理': ['proxy', 'http_proxy', 'socks5'],
  '超时': ['timeout', 'deadline', 'hang'],
  '死锁': ['deadlock', 'lock', 'busy', 'wal', 'contention'],
  '锁': ['lock', 'mutex', 'wal', 'busy'],
  '内存': ['memory', 'oom', 'ram', 'heap', 'leak'],
  '权限': ['permission', '403', '401', 'rbac', 'scope', 'auth'],
  '灰度': ['canary', 'rollout', 'blue-green', 'traffic'],
  '蓝绿': ['blue-green', 'canary', 'deploy', 'rollout'],
  '生产': ['production', 'prod'],
  '预发': ['staging', 'stg'],
  '定时': ['cron', 'cronjob', 'nightly', 'schedule'],
  '对账': ['reconcile', 'reconciliation', 'payment'],
  '导出': ['export', 'excel', 'openpyxl'],
  '租户': ['tenant', 'multi-tenant', 'rls'],
  '隔离': ['isolation', 'rls', 'row-level'],
  '链路追踪': ['tracing', 'otlp', 'jaeger', 'spans'],
  '追踪': ['tracing', 'trace', 'otlp', 'jaeger'],
  '指标': ['metrics', 'prometheus'],
  '桶': ['bucket', 'minio', 's3'],
  '对象存储': ['object', 'storage', 'minio', 's3', 'bucket'],
  '飞书': ['feishu', 'war-room', 'escalation'],
  '升级码': ['escalation', 'code', 'p0', 'outage'],
  '分片': ['shard', 'partitioning', 'streamrouter', 'routing'],
  '路由': ['router', 'routing', 'streamrouter', 'shard'],
  '故障': ['outage', 'incident', 'p0', 'error'],
  'canary': ['灰度', '蓝绿', 'rollout'],
  'blue-green': ['蓝绿', '灰度'],
  'reconciliation': ['对账', 'reconcile'],
  'cronjob': ['定时', 'cron', 'nightly'],
  'excel': ['导出', 'openpyxl'],
  'oom': ['内存', '暴涨', 'write_only'],
  'multi-tenant': ['租户', '隔离', 'rls'],
  'isolation': ['隔离', 'rls', 'tenant'],
  'database': ['数据库', 'db', 'sql'],
  'cache': ['缓存', 'redis', 'valkey'],
  'port': ['端口'],
  'build': ['构建', '编译'],
  'test': ['测试', 'unittest'],
  'deploy': ['部署', '发布'],
  'auth': ['认证', '鉴权', 'oauth', 'jwt'],
  'error': ['报错', '错误', '故障'],
  'fix': ['修复', '解决'],
  'preference': ['偏好', '习惯'],
  'comment': ['注释'],
  'owner': ['负责人', '维护'],
  'maintainer': ['负责人', '维护'],
  'review': ['审查', '评审'],
  'migrate': ['迁移', '切换'],
  'queue': ['队列', '消息'],
  'monitoring': ['监控', '告警'],
}

export const TEMPORAL_HISTORY_MARKERS = [
  'before', 'previously', 'formerly', 'originally', 'prior to', 'used to',
  'old ', 'earlier', 'previous', 'history', 'timeline', 'changed from',
  'migrated from', 'switched from', 'what was', 'when did', 'in q1', 'in q2',
  'in january', 'in february', 'in march', 'in april', 'in may', 'in june',
  '之前', '以前', '曾经', '原来', '最初', '旧的', '迁移前', '切换前',
  '历史', '时间线', '演变', '变化', '从什么', '原先', '早期', '之前用',
]

export const TEMPORAL_CURRENT_MARKERS = [
  'currently', 'now', 'today', 'latest', 'active', 'current', 'right now',
  '现在', '目前', '当前', '最新', '如今', '现行',
]

const MONTH_MAP = {
  january: 1, jan: 1, '一月': 1, '1月': 1,
  february: 2, feb: 2, '二月': 2, '2月': 2,
  march: 3, mar: 3, '三月': 3, '3月': 3,
  april: 4, apr: 4, '四月': 4, '4月': 4,
  may: 5, '五月': 5, '5月': 5,
  june: 6, jun: 6, '六月': 6, '6月': 6,
  july: 7, jul: 7, '七月': 7, '7月': 7,
  august: 8, aug: 8, '八月': 8, '8月': 8,
  september: 9, sep: 9, '九月': 9, '9月': 9,
  october: 10, oct: 10, '十月': 10, '10月': 10,
  november: 11, nov: 11, '十一月': 11, '11月': 11,
  december: 12, dec: 12, '十二月': 12, '12月': 12,
}

const GENERIC_QUERY_WORDS = new Set([
  'what', 'which', 'who', 'how', 'when', 'where', 'why', 'does', 'did', 'do',
  'is', 'are', 'was', 'were', 'can', 'could', 'should', 'would', 'will', 'the',
  'for', 'our', 'my', 'we', 'use', 'used', 'using', 'uses', 'run', 'runs',
  'running', 'currently', 'now', 'before', 'after', 'prior', 'from', 'into',
  'with', 'about', 'that', 'this', 'there', 'atlas', 'project', 'workspace',
  'service', 'system', 'app', 'flow', 'code', 'file', 'files', 'port', 'name',
  'endpoint', 'bucket', 'state', 'size', 'library', 'pipeline', 'secret',
  'deploy', 'staging', 'production', 'backend', 'frontend', 'unit',
  'test', 'tests', 'smoke', 'model', 'models', 'check', 'rule', 'rules',
  'user', 'prefer', 'prefers', 'right', 'new', 'old', 'change',
  'changes', 'error', 'fix', 'fixed', 'issue', 'day', 'month', 'global',
  'answer', 'concisely', 'repo', 'branch', 'schedule', 'default', 'release',
  'primary', 'relational', 'engine', 'cache', 'memory', 'recorded', 'preferences',
  '我们', '公司', '项目', '系统', '服务', '目前', '现在', '之前', '什么', '哪个',
  '怎么', '如何', '使用', '用的', '需要', '应该', '可以', '请问', '一下', '简短', '回答',
])

const TECH_TERMS = [
  'PostgreSQL', 'Postgres', 'MySQL', 'SQLite', 'Redis', 'Valkey', 'Kafka', 'NATS',
  'RabbitMQ', 'Docker', 'Kubernetes', 'FastAPI', 'Django', 'Next.js', 'React', 'Vue',
  'Rust', 'Go', 'Python', 'TypeScript', 'pnpm', 'npm', 'yarn', 'uv', 'poetry',
  'GitCode', 'GitHub', 'Prometheus', 'Grafana', 'OpenTelemetry', 'Jaeger', 'S3', 'MinIO',
  'ClickHouse', 'Elasticsearch', 'Qdrant', 'LanceDB', 'GraphQL', 'gRPC', 'Nginx', 'Caddy',
  'Traefik', 'Keychain', 'OAuth', 'JWT', 'OIDC', 'OpenHarmony', 'OHOS', 'Ninja', 'CMake',
  'Envoy', 'OrbStack', 'Vitest', 'Jest', 'Playwright', 'Vercel', 'Clerk', 'Feishu', 'PagerDuty',
]

export function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function parseIsoTs(tsStr) {
  if (!tsStr) return Date.now()
  const ms = Date.parse(String(tsStr).trim())
  return Number.isFinite(ms) ? ms : Date.now()
}

export function normalizeWorkspace(workspacePath) {
  if (!workspacePath) return 'global'
  const wp = String(workspacePath).trim()
  if (!wp || wp === 'global') return 'global'
  if (wp.startsWith('workspace:')) return wp.toLowerCase()
  const base = basename(wp.replace(/[\\/]+$/, '')) || 'default'
  const safe = base.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'default'
  return `workspace:${safe}`
}

export function scopeMatches(itemScope, targetWorkspace) {
  const itemS = normalizeWorkspace(itemScope)
  if (!targetWorkspace || targetWorkspace === 'global') return true
  const targetS = normalizeWorkspace(targetWorkspace)
  return itemS === 'global' || itemS === targetS
}

export function makeId(prefix, text, salt = '') {
  const h = createHash('sha1').update(`${prefix}:${text}:${salt}`).digest('hex').slice(0, 12)
  return `${prefix}_${h}`
}

export function estimateTokens(text) {
  if (!text) return 0
  let cjkChars = 0
  for (const m of text.matchAll(/[\u4e00-\u9fff]+/g)) cjkChars += m[0].length
  const nonCjk = text.length - cjkChars
  return Math.max(1, Math.floor(cjkChars * 1.1 + nonCjk / 3.8))
}

export function stemEn(word) {
  if (word.length <= 3) return word
  for (const suffix of ['ings', 'ing', 'ied', 'ies', 'ed', 'es', 'ly', 'ment', 'tion', 's']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      if (suffix === 'ies' || suffix === 'ied') return word.slice(0, -3) + 'y'
      return word.slice(0, -suffix.length)
    }
  }
  return word
}

export function tokenizeBilingual(text, includeCjkBigrams = true, keepStopwords = false) {
  if (!text) return []
  const tokens = []
  for (const m of text.matchAll(/[A-Za-z0-9_./:-]+/g)) {
    const raw = m[0]
    const low = raw.toLowerCase().replace(/^[._:/-]+|[._:/-]+$/g, '')
    if (!low) continue
    if (keepStopwords || !STOPWORDS.has(low)) tokens.push(low)
    for (const part of raw.split(/[_./:-]+/)) {
      if (!part) continue
      const subparts = part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
      for (const sp of subparts) {
        const sl = sp.toLowerCase()
        if (sl.length >= 2 && (keepStopwords || !STOPWORDS.has(sl))) {
          tokens.push(sl)
          const st = stemEn(sl)
          if (st !== sl && st.length >= 3) tokens.push(st)
        }
      }
    }
  }
  for (const m of text.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    if (run.length === 1) {
      if (keepStopwords || !STOPWORDS.has(run)) tokens.push(run)
      continue
    }
    if (includeCjkBigrams) {
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2)
        if (keepStopwords || !STOPWORDS.has(bg)) tokens.push(bg)
      }
      for (let i = 0; i < run.length - 2; i++) {
        tokens.push(run.slice(i, i + 3))
      }
    }
    if (run.length <= 6 && (keepStopwords || !STOPWORDS.has(run))) tokens.push(run)
  }
  return tokens
}

export function expandBilingualTerms(text) {
  const base = tokenizeBilingual(text, true, false)
  const expanded = [...base]
  const lowered = (text || '').toLowerCase()
  const seen = new Set(base)
  for (const [key, synonyms] of Object.entries(BILINGUAL_CONCEPT_MAP)) {
    if (lowered.includes(key) || seen.has(key)) {
      for (const syn of synonyms) {
        if (!seen.has(syn)) {
          expanded.push(syn)
          seen.add(syn)
        }
      }
    }
  }
  return expanded
}

export function buildFtsText(text) {
  const tokens = tokenizeBilingual(text, true, false)
  const expanded = expandBilingualTerms(text)
  return [...new Set([...tokens, ...expanded])].join(' ')
}

export function charNgramVector(text, expand = true) {
  const vec = Object.create(null)
  const add = (k, v) => { vec[k] = (vec[k] || 0) + v }
  const tokens = expand ? expandBilingualTerms(text) : tokenizeBilingual(text)
  for (const tok of tokens) add(`t:${tok}`, 1.4)
  const normAscii = (text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (normAscii) {
    for (const word of normAscii.split(/\s+/)) {
      if (word.length >= 4) {
        const padded = `^${word}$`
        for (let i = 0; i < padded.length - 2; i++) add(`c3:${padded.slice(i, i + 3)}`, 0.35)
      }
    }
  }
  for (const m of (text || '').matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    for (const ch of run) {
      if (!STOPWORDS.has(ch)) add(`u:${ch}`, 0.45)
    }
    for (let i = 0; i < run.length - 1; i++) add(`b:${run.slice(i, i + 2)}`, 1.2)
  }
  return vec
}

export function tfidfCosine(queryVec, docVec, idfMap = null) {
  if (!queryVec || !docVec) return 0
  let dot = 0
  let qNormSq = 0
  let dNormSq = 0
  for (const [k, qv] of Object.entries(queryVec)) {
    const w = idfMap ? (idfMap.get(k) ?? 1.0) : 1.0
    const qw = qv * w
    qNormSq += qw * qw
    const dv = docVec[k]
    if (dv) dot += qw * (dv * w)
  }
  if (dot <= 0) return 0
  for (const [k, dv] of Object.entries(docVec)) {
    const w = idfMap ? (idfMap.get(k) ?? 1.0) : 1.0
    const dw = dv * w
    dNormSq += dw * dw
  }
  const denom = Math.sqrt(qNormSq) * Math.sqrt(dNormSq)
  return denom > 0 ? dot / denom : 0
}

export function parseTemporalIntent(query) {
  const low = (query || '').toLowerCase()
  let isHistorical = TEMPORAL_HISTORY_MARKERS.some((m) => low.includes(m))
  const isCurrent = TEMPORAL_CURRENT_MARKERS.some((m) => low.includes(m))
  const dates = []
  for (const m of low.matchAll(/\b(20\d{2})[-/](\d{1,2})(?:[-/](\d{1,2}))?\b/g)) {
    dates.push([Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null])
  }
  const quarters = []
  for (const m of low.matchAll(/\b(20\d{2})?\s*q([1-4])\b/gi)) {
    quarters.push([m[1] ? Number(m[1]) : null, Number(m[2])])
  }
  const monthsSet = new Set()
  for (const [name, num] of Object.entries(MONTH_MAP)) {
    const re = new RegExp(`(?:^|\\b|[\\u4e00-\\u9fff])${escapeRegex(name)}(?:\\b|$|[\\u4e00-\\u9fff])`, 'i')
    if (re.test(low)) monthsSet.add(num)
  }
  const sessions = []
  for (const m of low.matchAll(/(?:session|会话)\s*#?\s*(\d+)/gi)) {
    sessions.push(Number(m[1]))
  }
  if ((dates.length || quarters.length || monthsSet.size || sessions.length) && !isCurrent) {
    isHistorical = true
  }
  return {
    isHistorical,
    isCurrent,
    dates,
    quarters,
    months: [...monthsSet],
    sessions,
  }
}

export function extractEntitiesAndSlots(text) {
  const entities = new Set()
  if (!text) return [[], []]
  for (const m of text.matchAll(/`([^`]{2,48})`/g)) {
    const val = m[1].trim()
    if (val) entities.add(val)
  }
  for (const m of text.matchAll(/\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b/g)) {
    entities.add(m[1])
  }
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9_-]{2,24})\b/g)) {
    const tok = m[1]
    if (!new Set(['THE', 'AND', 'FOR', 'NOT', 'BUT', 'ALL', 'USE', 'NOW', 'NEW', 'OLD', 'YES', 'API', 'UTC']).has(tok)) {
      entities.add(tok)
    }
  }
  for (const m of text.matchAll(/\b([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/g)) {
    if (m[1].length >= 4) entities.add(m[1])
  }
  const badFirst = new Set(['the', 'this', 'that', 'when', 'what', 'who', 'how', 'where', 'session', 'project', 'use', 'using', 'switched', 'migrated', 'moved', 'before', 'after', 'atlas', 'novaweb'])
  for (const m of text.matchAll(/\b([A-Z][a-z]{2,18}(?:\s+[A-Z][a-z]{2,18}){1,2})\b/g)) {
    const phrase = m[1]
    if (!badFirst.has(phrase.split(/\s+/)[0].toLowerCase())) entities.add(phrase)
  }
  for (const m of text.matchAll(/\b(?:port|端口)\s*[:=]?\s*(\d{2,5})\b/gi)) {
    entities.add(`port:${m[1]}`)
  }
  for (const m of text.matchAll(/\b([a-zA-Z0-9_-]+\.(?:py|ts|tsx|js|mjs|go|rs|cpp|h|gn|md|json|yaml|yml|toml|sql|sh))\b/g)) {
    entities.add(m[1])
  }
  const low = text.toLowerCase()
  for (const term of TECH_TERMS) {
    const re = new RegExp(`\\b${escapeRegex(term.toLowerCase())}\\b`)
    if (re.test(low)) entities.add(term)
  }
  for (const m of text.matchAll(/([\u4e00-\u9fff]{2,4}(?:服务|系统|模块|网关|仓库|平台|数据库|集群|引擎|流水线|组件))/g)) {
    entities.add(m[1])
  }

  const slotPatterns = [
    ['package_manager', /\b(pnpm|npm|yarn|bun|uv|poetry|pip)\b/gi],
    ['cache_backend', /\b(redis|valkey|memcached|dragonfly)\b/gi],
    ['database_backend', /\b(postgresql|postgres|mysql|sqlite|mariadb|mongodb|clickhouse|cockroachdb)\b/gi],
    ['message_broker', /\b(kafka|nats|rabbitmq|pulsar|sqs)\b/gi],
    ['web_framework', /\b(fastapi|django|flask|express|nestjs|gin|echo|axum|actix)\b/gi],
    ['reverse_proxy', /\b(nginx|caddy|traefik|envoy|haproxy)\b/gi],
    ['container_runtime', /\b(docker|podman|containerd|colima|orbstack)\b/gi],
    ['port_binding', /(?:port|端口)\s*[:=]?\s*(\d{2,5})/gi],
    ['test_runner', /\b(pytest|vitest|jest|mocha|unittest|cargo test|go test)\b/gi],
    ['ci_platform', /\b(github actions|gitlab ci|gitcode|jenkins|buildkite)\b/gi],
    ['reply_language', /(?:reply|respond|回复|输出).{0,15}(chinese|english|中文|英文|bilingual|中英)/gi],
    ['code_comments_policy', /(?:no|never|禁止|不要|不新增).{0,12}(comment|comments|注释)/gi],
    ['branch_policy', /(?:default|release|target|main|master).{0,18}?(?:branch|分支)\s+(?:is\s+|from\s+`?[a-zA-Z0-9/_-]+`?\s+to\s+|to\s+)?`?([a-zA-Z0-9/_-]+)`?/gi],
  ]
  const slots = []
  for (const [slotName, pat] of slotPatterns) {
    const matches = [...text.matchAll(pat)]
    if (matches.length) slots.push([slotName, matches[matches.length - 1][1].toLowerCase()])
  }
  return [[...entities].sort(), slots]
}

export function extractQueryAnchors(query) {
  const anchors = []
  const q = query || ''
  for (const m of q.matchAll(/`([^`]{2,40})`/g)) {
    const val = m[1].trim().toLowerCase()
    if (val && !GENERIC_QUERY_WORDS.has(val)) anchors.push(val)
  }
  const titleSkip = new Set(['what', 'which', 'who', 'how', 'when', 'where', 'why', 'should', 'can', 'does', 'in', 'on', 'if', 'is', 'are', 'before', 'after'])
  for (const m of q.matchAll(/\b([A-Z][a-zA-Z0-9_.-]{2,32})\b/g)) {
    const raw = m[1]
    const low = raw.toLowerCase()
    if (GENERIC_QUERY_WORDS.has(low) || STOPWORDS.has(low)) continue
    if (m.index === 0 && titleSkip.has(low)) continue
    anchors.push(low)
  }
  for (const m of q.matchAll(/\b([a-z0-9]+(?:[-_][a-z0-9]+)+)\b/g)) {
    const low = m[1].toLowerCase()
    if (low.length >= 4 && !GENERIC_QUERY_WORDS.has(low)) anchors.push(low)
  }
  for (const m of q.toLowerCase().matchAll(/\b([a-z]{2,}\d+[a-z0-9]*)\b/g)) {
    if (!GENERIC_QUERY_WORDS.has(m[1])) anchors.push(m[1])
  }
  return [...new Set(anchors)]
}
