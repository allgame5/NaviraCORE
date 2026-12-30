import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyOptions, harvestOptions, parseOptions, seedOptions, sharesOptions } from '../mc-options.ts'
import { GameLink } from '../game-link.ts'
import { exportKeys, importKeys, readFormerKeys, readKey, writeKey, type KeyPair } from '../message-keys.ts'
import { changeShared, readAllShared, readShared, writeAllShared } from '../shared-folder.ts'
import { formatSyncCode, newSyncCode, parseSyncCode, syncKey } from '../sync-crypto.ts'
import { collect, merge, pendingValues, sameDoc } from '../sync-doc.ts'

const folder = (): string => mkdtempSync(join(tmpdir(), 'navira-sync-'))
const optionsOf = (dir: string): Record<string, string> => parseOptions(readFileSync(join(dir, 'options.txt'), 'utf8'))
/** Schreibt options.txt so, wie Minecraft es beim Beenden tut. */
const play = (dir: string, change: Record<string, string>): void => {
  const now = existsSync(join(dir, 'options.txt')) ? optionsOf(dir) : {}
  writeFileSync(join(dir, 'options.txt'), Object.entries({ ...now, ...change }).map(([k, v]) => `${k}:${v}\n`).join(''))
}

test('Sync-Code: Tippfehler fallen auf, Striche und Kleinschreibung sind egal', () => {
  const code = newSyncCode()
  assert.equal(code.length, 25)
  assert.equal(parseSyncCode(formatSyncCode(code)), code)
  assert.equal(parseSyncCode(` ${formatSyncCode(code).toLowerCase()} `), code)
  assert.equal(parseSyncCode(code.slice(1)), null)
  const wrong = [...'ABCDEFGH'].map((c) => parseSyncCode(c + code.slice(1))).filter((c) => c && c !== code)
  assert.ok(wrong.length <= 3, 'fast jeder falsche Buchstabe wird erkannt')
})

test('Verschlüsselung: nur mit demselben Code, Account und Stand lesbar', () => {
  const code = newSyncCode()
  const key = syncKey(code, 'a')
  const box = key.seal(3, '{"geheim":1}')
  assert.equal(box.includes('geheim'), false)
  assert.equal(syncKey(code, 'a').open(3, box), '{"geheim":1}')
  assert.throws(() => key.open(4, box), 'alter Stand als neuer ausgegeben')
  assert.throws(() => syncKey(code, 'b').open(3, box))
  assert.throws(() => syncKey(newSyncCode(), 'a').open(3, box))
  assert.notEqual(syncKey(code, 'a').kid, syncKey(code, 'b').kid)
})

test('Abgleich: die jüngere Änderung gewinnt, die Reihenfolge ist egal', () => {
  const base = collect({ a: 1, b: 1 }, {}, 100)
  const one = collect({ a: 2, b: 1 }, base, 200)
  const two = collect({ a: 3, b: 5 }, base, 300)
  assert.ok(sameDoc(merge(one, two), merge(two, one)))
  assert.deepEqual(pendingValues({}, merge(one, two)), { a: 3, b: 5 })
  // Auch mit nachgehender Uhr zählt die Änderung.
  assert.equal(collect({ a: 9 }, base, 5).a!.t, 101)
  assert.equal(collect({ a: 9 }, base, 200, new Set(['a'])).a!.v, 1)
  assert.ok(sameDoc(collect({ o: { x: 1, y: 2 } }, collect({ o: { y: 2, x: 1 } }, {}, 1), 9), collect({ o: { x: 1, y: 2 } }, {}, 1)))
})

test('Gemeinsamer Ordner: „local.“ bleibt hier, fremde Namen werden nicht geschrieben', () => {
  process.env.NAVIRA_SHARED_DIR = folder()
  changeShared('mods/navirasocials.json', { sounds: false, 'local.microphone': 'USB' })
  changeShared('mods/navirasocials.json', { volume: 80 })
  assert.deepEqual(readAllShared(), { 'mods/navirasocials.json#sounds': false, 'mods/navirasocials.json#volume': 80 })
  const other = writeAllShared({
    'design.json#accent': 'pink', '../boese.json#x': 1, 'mods/../../x.json#x': 1, 'mods/a.json#local.x': 1, 'neu#x': 1
  })
  assert.deepEqual(other, ['../boese.json#x', 'mods/../../x.json#x', 'mods/a.json#local.x', 'neu#x'])
  assert.deepEqual(readShared('design.json'), { accent: 'pink' })
})

test('Minecraft-Einstellungen wandern in beide Richtungen, eigene bleiben je Instanz', () => {
  process.env.NAVIRA_SHARED_DIR = folder()
  const [old, fresh] = [folder(), folder()]
  play(old, { version: '4189', 'key_key.jump': 'key.keyboard.space', fov: '0.5', soundDevice: '"Boxen"', resourcePacks: '["a"]' })
  assert.equal(seedOptions(old), true)
  assert.equal(seedOptions(old), false)
  applyOptions(fresh)
  assert.deepEqual(optionsOf(fresh), { version: '4189', 'key_key.jump': 'key.keyboard.space', fov: '0.5' })
  // Im Spiel geändert, dazu schreibt die neuere Version eigene Werte
  play(fresh, { version: '4900', 'key_key.jump': 'key.keyboard.j', newThing: 'true', soundDevice: '"Headset"' })
  harvestOptions(fresh)
  applyOptions(old)
  assert.deepEqual(optionsOf(old), {
    version: '4900', 'key_key.jump': 'key.keyboard.j', fov: '0.5', soundDevice: '"Boxen"', resourcePacks: '["a"]', newThing: 'true'
  })
})

test('Minecraft-Einstellungen: zwei offene Spiele überschreiben sich nicht, anderes Format verdrängt nichts', () => {
  process.env.NAVIRA_SHARED_DIR = folder()
  const [a, b] = [folder(), folder()]
  changeShared('minecraft.json', { version: '4900', fov: '0.5', gamma: '0.1', graphics: '"fancy"' })
  applyOptions(a)
  applyOptions(b)
  play(a, { fov: '0.9' })
  play(b, { gamma: '1.0', graphics: '1' })
  harvestOptions(a)
  harvestOptions(b)
  assert.deepEqual(readShared('minecraft.json'), { version: '4900', fov: '0.9', gamma: '1.0', graphics: '"fancy"' })
  // Der Standard der Socials-Taste hängt an der Version und wird nicht verteilt.
  applyOptions(a)
  play(a, { 'key_key.navirasocials.open': 'key.keyboard.o' })
  harvestOptions(a)
  assert.equal('key_key.navirasocials.open' in readShared('minecraft.json'), false)
  assert.deepEqual(['1.12.2', '1.21.4', '26.4.1', '25w14a'].map(sharesOptions), [false, true, true, false])
})

const newPair = (): KeyPair => {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const { x } = publicKey.export({ format: 'jwk' }) as { x: string }
  return { secret: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), public: Buffer.from(x, 'base64url').toString('base64') }
}

test('Schlüssel liegen nur verschlüsselt auf der Festplatte, alte Dateien werden umgestellt', () => {
  process.env.NAVIRA_SHARED_DIR = folder()
  const dir = folder()
  const file = join(dir, 'identity.json')
  const pair = newPair()
  writeFileSync(file, JSON.stringify(pair))
  assert.deepEqual(readKey(dir), pair)
  assert.equal(readFileSync(file, 'utf8').includes(pair.secret), false)
  assert.deepEqual(readKey(dir), pair)
  // Ohne den Geräteschlüssel ist die Datei wertlos, der Abgleich stellt sie wieder her.
  process.env.NAVIRA_SHARED_DIR = folder()
  assert.throws(() => readKey(dir))
  assert.equal(importKeys(dir, { 'socials#identity': { ...pair } }), true)
  assert.deepEqual(readKey(dir), pair)
})

test('Zwei PCs mit eigenen Schlüsseln haben danach beide', () => {
  process.env.NAVIRA_SHARED_DIR = folder()
  const [pc1, pc2] = [folder(), folder()]
  const [one, two] = [newPair(), newPair()]
  writeKey(pc1, one)
  writeKey(pc2, two)
  const person = '11111111-1111-1111-1111-111111111111'
  writeFileSync(join(pc1, 'trusted.json'), JSON.stringify({ [person]: ['neu'] }))
  writeFileSync(join(pc2, 'trusted.json'), JSON.stringify({ [person]: ['alt'] }))
  assert.equal(importKeys(pc2, exportKeys(pc1)), true, 'PC 2 übernimmt den Schlüssel')
  assert.equal(importKeys(pc1, exportKeys(pc2)), false)
  assert.equal(importKeys(pc2, exportKeys(pc1)), false, 'danach ändert sich nichts mehr')
  assert.deepEqual(exportKeys(pc1), exportKeys(pc2))
  assert.deepEqual([readKey(pc1), readFormerKeys(pc1)], [one, [two]])
  assert.deepEqual(exportKeys(pc1)[`socials#trusted:${person}`], ['alt', 'neu'])
  assert.throws(() => importKeys(pc1, { 'socials#identity': { secret: one.secret, public: two.public } }))
  assert.deepEqual(readKey(pc1), one)
})

test('Leitung zum Spiel: nur mit Kennwort', async () => {
  const seen: string[] = []
  const link = new GameLink({ joined: (m) => seen.push(Object.keys(m).join()), changed: () => seen.push('changed') })
  await link.start()
  const [port, token] = link.env.NAVIRA_LINK!.split(':')
  const talk = (lines: string[]): Promise<string> => new Promise((resolve) => {
    let got = ''
    const s = connect(Number(port), '127.0.0.1', () => s.write(lines.map((l) => `${l}\n`).join('')))
    s.on('data', (d) => { got += String(d); setTimeout(() => s.destroy(), 30) }).on('close', () => resolve(got)).on('error', () => {})
  })
  assert.equal(await talk(['{"t":"hello","token":"falsch"}', '{"t":"changed"}']), '')
  assert.equal(await talk(['{"t":"changed"}']), '')
  assert.deepEqual(seen, [])
  assert.equal(await talk([`{"t":"hello","token":"${token}","mods":{"naviracore":"1.0.0"}}`, '{"t":"changed"}']), '{"t":"ready"}\n')
  assert.deepEqual(seen, ['naviracore', 'changed'])
  link.stop()
})
