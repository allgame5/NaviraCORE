import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
// @ts-expect-error Der Server ist JavaScript ohne Typen.
import { createApp } from '../../server/src/app.js'
// @ts-expect-error
import { loadTls } from '../../server/src/tls.js'
import { changeShared, exportKeys, GameLink, importKeys, loadSyncCode, loadSyncState, newSyncCode, readAllShared, readKey, readShared, saveSyncCode, saveSyncState, SyncClient, SyncServer, syncKey, writeAllShared, type Values } from '../index.ts'

/** Klassenpfad der gebauten Mod samt Probe, siehe Workflow. Ohne ihn werden diese Tests übersprungen. */
const classpath = process.env.NAVIRACORE_CLASSPATH
const options = { skip: !classpath }
const folder = (): string => mkdtempSync(join(tmpdir(), 'core-java-'))
const on = <T>(dir: string, work: () => T): T => {
  process.env.NAVIRA_SHARED_DIR = dir
  return work()
}
const java = async (dir: string, args: string[], env = {}): Promise<string> =>
  (await promisify(execFile)('java', ['-cp', classpath!, 'Probe', ...args], { env: { ...process.env, NAVIRA_SHARED_DIR: dir, ...env } })).stdout.trim()

test('Java und Launcher lesen dieselben Schlüsseldateien', options, async () => {
  const [shared, keys] = [folder(), folder()]
  const created = await java(shared, ['open', keys])
  const pair = on(shared, () => readKey(keys))
  assert.equal(pair.public, created)
  assert.equal(readFileSync(join(keys, 'identity.json'), 'utf8').includes(pair.secret), false)
  // Offene Datei aus NaviraSOCIALS 1.7
  writeFileSync(join(keys, 'identity.json'), JSON.stringify(pair))
  assert.equal(await java(shared, ['open', keys]), created)
  assert.equal(readFileSync(join(keys, 'identity.json'), 'utf8').includes(pair.secret), false)
  assert.deepEqual(on(shared, () => readKey(keys)), pair)
  await assert.rejects(java(folder(), ['open', keys]), 'fremder PC ohne Geräteschlüssel')
  assert.deepEqual(on(shared, () => readKey(keys)), pair)
  // Was der Launcher ergänzt hat, bleibt beim Bestätigen im Spiel erhalten.
  const [one, two] = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']
  on(shared, () => importKeys(keys, { [`socials#trusted:${one}`]: ['a'] }))
  assert.equal(await java(shared, ['trust', keys, two, 'b']), 'true')
  const all = on(shared, () => exportKeys(keys))
  assert.deepEqual([all[`socials#trusted:${one}`], all[`socials#trusted:${two}`]], [['a'], ['b']])
})

test('Java meldet Änderungen über die Leitung', options, async () => {
  let changed = 0
  let joined = false
  const link = new GameLink({ joined: () => { joined = true }, changed: () => { changed++ } })
  await link.start()
  assert.equal(await java(folder(), ['link'], link.env), 'true')
  assert.deepEqual([joined, changed], [true, 1])
  link.stop()
})

test('Die Mod gleicht ohne Launcher ab, danach macht der Launcher weiter', options, async () => {
  const dataDir = folder()
  const { tls, pin } = loadTls(dataDir)
  const app = createApp({ dataDir, tls, pin, offline: true })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  const address = `127.0.0.1:${(app.server.address() as AddressInfo).port}#${pin}`
  const uuid = '11111111-2222-3333-4444-555555555555'
  const code = newSyncCode()
  /** Ein Abgleich des Launchers auf dem PC mit diesem Ordner */
  const launcher = async (dir: string, extra: Values): Promise<Values> => {
    await on(dir, async () => {
      if (!loadSyncCode(uuid)) saveSyncCode(uuid, code, address)
      await new Promise<void>((resolve, reject) => {
        const client = new SyncClient({
          server: new SyncServer(address), uuid, login: async () => 'Anna',
          key: () => syncKey(loadSyncCode(uuid)!, uuid), load: loadSyncState, save: saveSyncState,
          readLocal: () => ({ ...readAllShared(), ...extra }),
          writeLocal: (v) => writeAllShared(v).filter((k) => !(k in extra) || void (extra[k] = v[k]!)),
          state: (s) => { if (s.status === 'ready') { client.close(); resolve() } },
          erased: () => reject(new Error('gelöscht')), warn: (w) => reject(new Error(w))
        })
        client.connect()
      })
    })
    return extra
  }
  const [pc1, pc2] = [folder(), folder()]
  on(pc1, () => changeShared('design.json', { theme: 'pink' }))
  await launcher(pc1, { 'launcher#language': 'de' })

  // PC 2: einmal im Launcher eingerichtet, danach startet das Spiel aus einem anderen Launcher
  await launcher(pc2, { 'launcher#language': 'de' })
  on(pc1, () => changeShared('design.json', { theme: 'grün & <schön>' }))
  await launcher(pc1, { 'launcher#language': 'en' })
  assert.equal(await java(pc2, ['sync', uuid, 'Anna']), 'true')
  assert.equal(on(pc2, () => readShared('design.json')).theme, 'grün & <schön>')
  await java(pc2, ['put', 'navirasocials', 'windowSize', 'large'])
  assert.equal(await java(pc2, ['sync', uuid, 'Anna']), 'true')
  await launcher(pc1, { 'launcher#language': 'en' })
  assert.equal(on(pc1, () => readShared('mods/navirasocials.json')).windowSize, 'large')
  // Die Sprache konnte die Mod nicht übernehmen. Der alte Wert auf PC 2 darf sie nicht zurücksetzen.
  assert.deepEqual(await launcher(pc2, { 'launcher#language': 'de' }), { 'launcher#language': 'en' })
  assert.ok(existsSync(join(pc2, 'keys', 'state.box')))
  // Ohne eingerichteten Abgleich passiert nichts.
  assert.equal(await java(folder(), ['sync', uuid, 'Anna']), 'false')
  await app.close()
})

test('Die Mod erkennt andere Navira-Spieler', options, async () => {
  const dataDir = folder()
  const { tls, pin } = loadTls(dataDir)
  const app = createApp({ dataDir, tls, pin, offline: true, listMs: 0 })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  const address = `127.0.0.1:${(app.server.address() as AddressInfo).port}#${pin}`
  const anna = createHash('md5').update('OfflinePlayer:Anna').digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
  // zeigt sich, versteckt sich, zeigt sich, hört auf; danach endet der Thread und die Liste ist leer
  assert.equal(await java(folder(), ['players', address, anna]), 'true false true false true false')
  await app.close()
})
