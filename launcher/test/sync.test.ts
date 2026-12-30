import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
// @ts-expect-error Der Server ist JavaScript ohne Typen.
import { createApp } from '../../server/src/app.js'
// @ts-expect-error
import { loadTls } from '../../server/src/tls.js'
import { SyncClient, type SyncMemory } from '../sync-client.ts'
import { newSyncCode, syncKey } from '../sync-crypto.ts'
import type { Values } from '../sync-doc.ts'
import { SyncServer } from '../sync-server.ts'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (done()) return
    await wait(25)
  }
  throw new Error(`Zeit abgelaufen: ${what}`)
}

const dataDir = mkdtempSync(join(tmpdir(), 'core-e2e-'))
const { tls, pin } = loadTls(dataDir)
let port = 0
async function startServer() {
  const app = createApp({ dataDir, tls, pin, offline: true })
  await new Promise<void>((r) => app.server.listen(port, '127.0.0.1', r))
  port = (app.server.address() as AddressInfo).port
  return app
}

function newPc(values: Values, code: string | null, name = 'Anna', address = `127.0.0.1:${port}#${pin}`) {
  const p = { values, code, memory: null as SyncMemory | null, warns: [] as string[], erased: 0, hold: new Set<string>(), client: null as unknown as SyncClient }
  p.client = new SyncClient({
    server: new SyncServer(address), uuid: name, login: async () => name,
    key: () => (p.code ? syncKey(p.code, name) : null),
    load: () => p.memory, save: (m) => { p.memory = structuredClone(m) },
    readLocal: () => ({ ...p.values }),
    writeLocal: (v) => {
      const held: string[] = []
      for (const [k, value] of Object.entries(v)) if (p.hold.has(k)) held.push(k); else p.values[k] = value
      return held
    },
    state: () => {}, erased: () => { p.erased++; p.code = null }, warn: (w) => p.warns.push(w)
  })
  p.client.connect()
  return p
}

test('Zwei PCs und ein echter Server über TLS', async () => {
  let app = await startServer()
  const code = newSyncCode()
  const a = newPc({ 'design.json#accent':'pink', key:'J' }, null)
  await until(() => a.client.state.status==='setup','setup')
  assert.equal(a.client.state.remote,false)
  a.code = code
  await a.client.run()
  assert.equal(a.client.state.status,'ready')
  // neuer PC mit Standardwerten: Server gewinnt, eigenes kommt dazu
  const b = newPc({ 'design.json#accent':'navira', key:'SPACE', nurB: 1 }, null)
  await until(() => b.client.state.status==='setup','b setup')
  assert.equal(b.client.state.remote,true)
  b.code = newSyncCode()
  await b.client.run()
  assert.equal(b.client.state.status,'wrongCode')
  assert.equal(b.values.key,'SPACE')
  b.code = code
  await b.client.run()
  assert.deepEqual(b.values,{ 'design.json#accent':'pink', key:'J', nurB:1 })
  await until(() => a.values.nurB===1,'a bekommt nurB')
  // live
  a.values.key='K'
  a.client.poke()
  await until(() => b.values.key==='K','live')
  // gleichzeitig
  a.values.x=1
  b.values.y=2
  await Promise.all([a.client.run(), b.client.run()])
  await until(() => a.values.y===2 && b.values.x===1,'gleichzeitig')
  // zurückgehalten: alter Wert darf nicht als neu gelten
  b.hold.add('key')
  a.values.key='L'
  await a.client.run()
  await until(() => b.client.remote.rev===a.client.remote.rev,'rev')
  await b.client.run()
  await b.client.run()
  assert.equal(b.values.key,'K')
  assert.equal(a.values.key,'L')
  b.hold.clear()
  await b.client.run()
  assert.equal(b.values.key,'L')
  // offline ändern
  await app.close()
  await until(() => a.client.state.status==='failed' && b.client.state.status==='failed','offline')
  a.values.off='A'
  await a.client.run()
  assert.equal(a.memory!.dirty,true)
  app = await startServer()
  await until(() => b.values.off==='A','nach Neustart')
  // Ruhe: keine Endlosschleife
  await wait(300)
  const rev=a.client.remote.rev
  await a.client.run()
  await b.client.run()
  await wait(300)
  assert.equal(a.client.remote.rev,rev)
  // Server sieht nichts Lesbares
  const row=app.db.get('SELECT * FROM vaults')
  assert.ok(!Buffer.from(row.box).includes('accent'))
  assert.ok(!JSON.stringify(row).includes(code))
  // zweiter Account bleibt getrennt
  const c = newPc({}, null, 'Ben')
  await until(()=>c.client.state.status==='setup','ben')
  assert.equal(c.client.state.remote,false)
  // löschen
  await a.client.erase()
  a.code=null
  a.memory = null
  await a.client.run()
  await until(() => b.erased===1,'b erfährt vom Löschen')
  assert.equal(app.db.get('SELECT COUNT(*) n FROM vaults').n,0)
  assert.equal(b.values.key,'L')

  // Ein Server mit anderem Schlüssel bekommt nichts zu sehen.
  const d = newPc({}, null, 'Dora', `127.0.0.1:${port}#${'A'.repeat(43)}`)
  await until(() => d.client.state.status === 'failed', 'falscher Fingerabdruck')
  assert.match(d.warns[0]!, /anderen Schlüssel/)
  assert.throws(() => new SyncServer('94.75.223.102:6467'), /Fingerabdruck/)
  for (const p of [a, b, c, d]) p.client.close()
  await app.close()
})
