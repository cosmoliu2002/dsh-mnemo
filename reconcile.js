import { escapeRegex, tfidfCosine, tokenizeBilingual } from './text_utils.js'

const UPDATE_MARKERS = [
  'switched from', 'migrated from', 'moved from', 'replaced', 'upgraded from',
  'changed from', 'no longer', 'instead of', 'deprecated', 'now uses', 'now runs',
  'now prefers', 'updated to', '迁移到', '改用', '切换为', '切换到', '替换为',
  '不再使用', '改为', '升级到', '现在使用', '现改为', '换成',
]

const MIGRATION_PAIR_PATTERNS = [
  /(?:migrated|switched|moved|upgraded|changed|replaced)[^.;]{0,48}?\bfrom\s+`?([A-Za-z0-9_.:-]+(?:\s+[A-Za-z0-9_.:-]+)?)`?\s+to\s+`?([A-Za-z0-9_.:-]+)`?/gi,
  /\breplaced\s+(?:[a-zA-Z0-9 _-]{0,25}?\s+)?`?([A-Za-z0-9_.:-]+)`?\s+with\s+`?([A-Za-z0-9_.:-]+)`?/gi,
  /从\s*`?([A-Za-z0-9_.\u4e00-\u9fff-]+)`?\s*(?:迁移到|切换到|改为|换成|升级到)\s*`?([A-Za-z0-9_.\u4e00-\u9fff-]+)`?/gi,
]

const GENERIC_SUBJECT_TOKENS = new Set([
  'atlas', 'novaweb', 'ohos', 'openharmony', 'project', 'workspace', 'service',
  'system', 'app', 'application', 'user', 'team', 'currently', 'now', 'new',
  'old', 'previously', 'initially', 'formerly', 'uses', 'using', 'used', 'runs',
  'running', 'backend', 'layer', 'cluster', 'local', 'staging', 'production',
])

function compatibleForReconcile(kindNew, kindOld) {
  if (kindNew === 'experience' || kindOld === 'experience') return false
  if (kindNew === 'episode' || kindOld === 'episode') return false
  if ((kindNew === 'preference') !== (kindOld === 'preference')) return false
  return true
}

function extractMigrationOldTargets(text) {
  const olds = []
  const t = text || ''
  for (const pat of MIGRATION_PAIR_PATTERNS) {
    for (const m of t.matchAll(pat)) {
      const rawOld = m[1].replace(/^[ `.,;:]+|[ `.,;:]+$/g, '')
      if (!rawOld) continue
      olds.push(rawOld.toLowerCase())
      const firstTok = rawOld.split(/\s+/)[0].toLowerCase()
      if (firstTok.length >= 2 && !new Set(['the', 'a', 'an', 'port', 'reverse', 'proxy']).has(firstTok)) {
        olds.push(firstTok)
      }
      for (const num of rawOld.matchAll(/\b\d{2,5}\b/g)) olds.push(num[0])
    }
  }
  return [...new Set(olds)]
}

function subjectOverlapScore(textNew, textOld, slotValues) {
  const excl = new Set([...GENERIC_SUBJECT_TOKENS, ...[...slotValues].map((v) => v.toLowerCase())])
  const tNew = new Set(tokenizeBilingual(textNew, true, false).filter((t) => !excl.has(t)))
  const tOld = new Set(tokenizeBilingual(textOld, true, false).filter((t) => !excl.has(t)))
  if (!tNew.size || !tOld.size) return 0
  let inter = 0
  for (const t of tNew) if (tOld.has(t)) inter++
  return inter / Math.max(1, Math.min(tNew.size, tOld.size))
}

export function findReconciliationTargets(newText, newKind, newSlots, newVec, activeRows, vecLookup, idf) {
  const lowNew = (newText || '').toLowerCase()
  const hasUpdateCue = UPDATE_MARKERS.some((m) => lowNew.includes(m))
  const migOlds = extractMigrationOldTargets(newText)
  const newSlotMap = Object.fromEntries(newSlots)
  const superseded = []

  for (const row of activeRows) {
    const rid = row.id
    const oldText = row.text
    const oldKind = row.kind
    const oldSlots = Object.fromEntries(row.slots)
    const oldVec = vecLookup.get(rid) || {}
    const sim = tfidfCosine(newVec, oldVec, idf)
    if (sim >= 0.9 && oldKind === newKind) return ['reinforce', [rid]]
    if (!compatibleForReconcile(newKind, oldKind)) continue

    const oldLow = oldText.toLowerCase()
    const sharedSlots = Object.keys(newSlotMap).filter((k) => k in oldSlots)
    const slotConflict = sharedSlots.some((k) => newSlotMap[k] !== oldSlots[k])
    const allSlotVals = new Set([...Object.values(newSlotMap), ...Object.values(oldSlots)])
    const subjOv = subjectOverlapScore(newText, oldText, allSlotVals)

    let migHitsOld = false
    for (const mo of migOlds) {
      if (mo.length >= 2) {
        const re = new RegExp(`(?:^|\\b|[^a-z0-9])${escapeRegex(mo)}(?:\\b|$|[^a-z0-9])`)
        if (re.test(oldLow)) {
          migHitsOld = true
          break
        }
      }
    }

    const oldSlotNamedInNew = sharedSlots.some((k) => {
      const val = oldSlots[k]
      if (!val || val.length < 2 || newSlotMap[k] === val) return false
      const re = new RegExp(`(?:^|\\b|[^a-z0-9])${escapeRegex(val)}(?:\\b|$|[^a-z0-9])`)
      return re.test(lowNew)
    })

    if (migHitsOld && (slotConflict || subjOv >= 0.3 || sim >= 0.25)) {
      superseded.push(rid)
    } else if (slotConflict && oldSlotNamedInNew && (hasUpdateCue || subjOv >= 0.25)) {
      superseded.push(rid)
    } else if (slotConflict && subjOv >= 0.45 && sim >= 0.34) {
      superseded.push(rid)
    }
  }

  if (superseded.length) return ['supersede', superseded]
  return ['add', []]
}
