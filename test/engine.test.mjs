import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HindsightHybridEngine } from '../engine.js'

test('bi-temporal supersede, historical recall, 3-hop PPR, abstention, and cross-process sync', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mnemo-test-'))
  try {
    const engA = new HindsightHybridEngine(dir)
    const engB = new HindsightHybridEngine(dir)

    engA.retain({ text: 'Atlas cache runs Redis 7.0 on port 6379.', scope: 'workspace:atlas', kind: 'fact', timestamp: '2026-01-15T10:00:00Z' })
    const upd = engA.retain({ text: 'Atlas cache switched from Redis 7.0 on port 6379 to Valkey 8.0 on port 6380.', scope: 'workspace:atlas', kind: 'decision', timestamp: '2026-06-18T10:00:00Z' })
    assert.equal(upd.action, 'supersede')
    assert.equal(upd.superseded.length, 1)

    engA.retain({ text: 'OrderGateway depends on LedgerCore for balance checks.', scope: 'workspace:atlas', kind: 'fact', timestamp: '2026-01-22T10:00:00Z' })
    engA.retain({ text: 'Atlas 中 LedgerCore 由 Core Finance 团队的 Lin Mei 维护。', scope: 'workspace:atlas', kind: 'fact', timestamp: '2026-03-01T10:00:00Z' })
    engA.retain({ text: 'Lin Mei requires PRs to include label `fin-signoff` and pass `make ledger-verify`.', scope: 'workspace:atlas', kind: 'fact', timestamp: '2026-05-14T10:00:00Z' })
    engA.retain({ text: 'NovaWeb deploys to Vercel edge project `nova-prod-edge`.', scope: 'workspace:nova-web', kind: 'fact', timestamp: '2026-08-22T10:00:00Z' })
    engA.reflect()

    const cur = engB.recall('Atlas 目前缓存用什么引擎和端口？', { workspace: 'workspace:atlas' })
    assert.equal(cur.abstained, false)
    assert.ok(cur.items[0].text.includes('Valkey 8.0'))
    assert.equal(cur.items.some((i) => i.is_superseded), false)

    const hist = engB.recall('Before Atlas switched to Valkey, what cache engine and port did it run on?', { workspace: 'workspace:atlas' })
    assert.equal(hist.abstained, false)
    assert.ok(hist.items[0].is_superseded)
    assert.ok(hist.items[0].text.includes('6379'))

    const mh = engB.recall('OrderGateway downstream balance service maintainer PR label make target', { workspace: 'workspace:atlas' })
    assert.ok(mh.items.some((i) => i.text.includes('fin-signoff')))

    const iso = engB.recall('What Stripe webhook secret and NovaWeb Vercel edge project name?', { workspace: 'workspace:atlas' })
    assert.equal(iso.abstained, true)
    assert.equal(iso.items.length, 0)

    const nova = engB.recall('NovaWeb Vercel edge project name', { workspace: 'workspace:nova-web' })
    assert.equal(nova.abstained, false)
    assert.ok(nova.items[0].text.includes('nova-prod-edge'))

    engA.close()
    engB.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
