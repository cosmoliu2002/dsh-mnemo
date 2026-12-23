import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { HindsightHybridEngine } from '../engine.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENGINE_URL = pathToFileURL(join(HERE, '..', 'engine.js')).href
const PY_MNEMO_LIB = join(homedir(), '.gemini', 'config', 'plugins', 'mnemo', 'scripts', 'lib')

function runChild(cmd, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`exit ${code}: ${stderr || stdout}`))
        return
      }
      resolve(stdout.trim())
    })
  })
}

function spawnNodeWriter(dir, workerTag, count, scope = 'workspace:wal-test') {
  const script = `
    import { HindsightHybridEngine } from ${JSON.stringify(ENGINE_URL)};
    const eng = new HindsightHybridEngine(process.env.MNEMO_TEST_DIR);
    for (let i = 0; i < ${count}; i++) {
      const token = \`${workerTag}Item\${i}Tag\${i * 17 + 3}\`;
      const res = eng.retain({
        text: \`Module \${token} handles endpoint /v1/\${token} for domain \${token}Domain.\`,
        scope: ${JSON.stringify(scope)},
        kind: 'fact',
        timestamp: \`2026-06-\${String((i % 20) + 1).padStart(2, '0')}T10:00:00Z\`,
      });
      if (!res || !res.id) throw new Error('missing retain id');
    }
    eng.reflect();
    eng.close();
  `
  return runChild(process.execPath, ['--input-type=module', '-e', script], { MNEMO_TEST_DIR: dir })
}

test('multi-process Node WAL concurrent writes synchronize to open reader via data_version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mnemo-wal-node-'))
  const reader = new HindsightHybridEngine(dir)
  try {
    const countPerWorker = 12
    await Promise.all([
      spawnNodeWriter(dir, 'Alpha', countPerWorker),
      spawnNodeWriter(dir, 'Bravo', countPerWorker),
      (async () => {
        for (let i = 0; i < countPerWorker; i++) {
          const token = `ParentItem${i}Tag${i * 19 + 5}`
          reader.retain({
            text: `Module ${token} handles endpoint /v1/${token} for domain ${token}Domain.`,
            scope: 'workspace:wal-test',
            kind: 'fact',
            timestamp: `2026-06-${String((i % 20) + 1).padStart(2, '0')}T11:00:00Z`,
          })
        }
      })(),
    ])

    const all = reader.list({ workspace: 'workspace:wal-test', status: 'active', limit: 100 })
    assert.equal(all.length, countPerWorker * 3)

    const hit1 = reader.recall('AlphaItem11Tag190 endpoint', { workspace: 'workspace:wal-test' })
    assert.equal(hit1.abstained, false)
    assert.ok(hit1.items.some((item) => item.text.includes('AlphaItem11Tag190')))

    const hit2 = reader.recall('BravoItem11Tag190 endpoint', { workspace: 'workspace:wal-test' })
    assert.equal(hit2.abstained, false)
    assert.ok(hit2.items.some((item) => item.text.includes('BravoItem11Tag190')))
  } finally {
    reader.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cross-runtime Node and Python WAL live sync, supersede, and concurrent burst', { skip: !existsSync(PY_MNEMO_LIB) }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mnemo-wal-cross-'))
  const nodeEng = new HindsightHybridEngine(dir)
  const pySessionScript = `
import json, sys
sys.path.insert(0, sys.argv[1])
from engines.hindsight_hybrid import HindsightHybridMemoryEngine

eng = HindsightHybridMemoryEngine(sys.argv[2])
for line in sys.stdin:
    req = json.loads(line)
    op = req["op"]
    if op == "recall":
        out = eng.recall(req["query"], workspace=req["workspace"])
    elif op == "retain":
        out = eng.ingest(req["payload"])
    elif op == "reflect":
        out = eng.reflect()
    elif op == "quit":
        eng.close()
        break
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\\n")
    sys.stdout.flush()
`
  const pyChild = spawn('/usr/bin/python3', ['-u', '-c', pySessionScript, PY_MNEMO_LIB, dir], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let pyErr = ''
  pyChild.stderr.on('data', (chunk) => { pyErr += chunk })

  const pendingLines = []
  let lineBuf = ''
  pyChild.stdout.on('data', (chunk) => {
    lineBuf += chunk.toString('utf8')
    let idx
    while ((idx = lineBuf.indexOf('\n')) !== -1) {
      const line = lineBuf.slice(0, idx)
      lineBuf = lineBuf.slice(idx + 1)
      const resolver = pendingLines.shift()
      if (resolver) resolver(JSON.parse(line))
    }
  })

  const pyCall = (req) => new Promise((resolve, reject) => {
    if (pyChild.exitCode !== null) {
      reject(new Error(`python child already exited ${pyChild.exitCode}: ${pyErr}`))
      return
    }
    const onExit = (code) => reject(new Error(`python child exited ${code}: ${pyErr}`))
    pyChild.once('exit', onExit)
    pendingLines.push((data) => {
      pyChild.off('exit', onExit)
      resolve(data)
    })
    pyChild.stdin.write(`${JSON.stringify(req)}\n`)
  })

  try {
    nodeEng.retain({
      text: 'Phoenix queue runs RabbitMQ 3.12 on port 5672.',
      scope: 'workspace:phoenix',
      kind: 'fact',
      timestamp: '2026-02-01T10:00:00Z',
    })

    const pyBefore = await pyCall({
      op: 'recall',
      query: 'Phoenix queue broker port',
      workspace: 'workspace:phoenix',
    })
    assert.equal(pyBefore.abstained, false)
    assert.ok(pyBefore.items.some((item) => item.text.includes('RabbitMQ 3.12')))

    const pyUpd = await pyCall({
      op: 'retain',
      payload: {
        text: 'Phoenix queue migrated from RabbitMQ 3.12 on port 5672 to NATS 2.10 on port 4222.',
        scope: 'workspace:phoenix',
        kind: 'decision',
        timestamp: '2026-07-01T10:00:00Z',
      },
    })
    assert.equal(pyUpd.action, 'supersede')
    await pyCall({ op: 'reflect' })

    const nodeAfter = nodeEng.recall('Phoenix queue currently uses which broker and port?', { workspace: 'workspace:phoenix' })
    assert.equal(nodeAfter.abstained, false)
    assert.ok(nodeAfter.items[0].text.includes('NATS 2.10'))
    assert.equal(nodeAfter.items.some((item) => item.is_superseded), false)

    const nodeHist = nodeEng.recall('Before Phoenix migrated to NATS, which broker and port did it use?', { workspace: 'workspace:phoenix' })
    assert.equal(nodeHist.abstained, false)
    assert.ok(nodeHist.items[0].is_superseded)
    assert.ok(nodeHist.items[0].text.includes('5672'))

    const pyBurstScript = `
import sys
sys.path.insert(0, sys.argv[1])
from engines.hindsight_hybrid import HindsightHybridMemoryEngine

eng = HindsightHybridMemoryEngine(sys.argv[2])
for i in range(10):
    token = f"PyBurstItem{i}Tag{i * 23 + 7}"
    eng.ingest({
        "text": f"Component {token} exposes route /py/{token} in cluster {token}Cluster.",
        "scope": "workspace:phoenix-burst",
        "kind": "fact",
        "timestamp": f"2026-07-{i + 1:02d}T10:00:00Z",
    })
eng.close()
`
    await Promise.all([
      spawnNodeWriter(dir, 'Charlie', 10, 'workspace:node-burst'),
      runChild('/usr/bin/python3', ['-c', pyBurstScript, PY_MNEMO_LIB, dir]),
    ])

    const pyItems = nodeEng.list({ workspace: 'workspace:phoenix-burst', status: 'active', limit: 50 })
    assert.equal(pyItems.length, 10)
    const nodeItems = nodeEng.list({ workspace: 'workspace:node-burst', status: 'active', limit: 50 })
    assert.equal(nodeItems.length, 10)
  } finally {
    if (pyChild.exitCode === null) {
      try {
        pyChild.stdin.write(`${JSON.stringify({ op: 'quit' })}\n`)
        pyChild.stdin.end()
      } catch {}
      await Promise.race([
        new Promise((resolve) => pyChild.once('close', resolve)),
        new Promise((resolve) => setTimeout(() => { pyChild.kill('SIGKILL'); resolve() }, 2000)),
      ])
    }
    nodeEng.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
