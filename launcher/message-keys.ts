import { createPrivateKey, createPublicKey } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { open, seal } from './cipher.ts'
import { deviceKey } from './device-key.ts'
import { replaceFile } from './shared-folder.ts'
import { same, type Values } from './sync-doc.ts'

/** Schlüssel von NaviraSOCIALS auf der Festplatte. Dasselbe Format schreibt die Mod (crypto/MessageKeys.java). */
export interface KeyPair { secret: string; public: string }
interface SealedPair { public: string; sealed: string }
type Trusted = Record<string, string[]>

const HINT = 'Geheim! Gib diese Datei niemandem. Sie wird von NaviraCORE verschlüsselt.'
const IDENTITY = 'socials#identity'
const FORMER = 'socials#former'
const TRUSTED = 'socials#trusted:'

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64')
const unb64 = (s: string): Buffer => Buffer.from(s, 'base64')
const info = (key: string): string => `naviracore key v1|${key}`
const isPair = (v: unknown): v is KeyPair => typeof (v as KeyPair | null)?.secret === 'string' && typeof (v as KeyPair).public === 'string'
const sealPair = (pair: KeyPair): SealedPair => ({ public: pair.public, sealed: b64(seal(deviceKey(), info(pair.public), unb64(pair.secret))) })

function check(pair: KeyPair): KeyPair {
  const jwk = createPublicKey(createPrivateKey({ key: unb64(pair.secret), format: 'der', type: 'pkcs8' })).export({ format: 'jwk' }) as { x: string }
  if (b64(Buffer.from(jwk.x, 'base64url')) !== pair.public) throw new Error('Schlüssel passen nicht zusammen')
  return pair
}

/** Bis NaviraSOCIALS 1.7 lag der Schlüssel offen in der Datei. */
function openPair(o: Partial<KeyPair & SealedPair>): KeyPair {
  if (isPair(o)) return check({ secret: o.secret, public: o.public })
  if (typeof o?.public !== 'string' || typeof o.sealed !== 'string') throw new Error('Schlüsseldatei unvollständig')
  return check({ secret: b64(open(deviceKey(), info(o.public), unb64(o.sealed))), public: o.public })
}

const readJson = <T>(file: string, fallback: T): T => (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as T | null) ?? fallback) : fallback)
const writeSecret = (file: string, value: unknown): void => replaceFile(file, JSON.stringify(value, null, 2), 0o600)

/** Der aktuelle Schlüssel. Liegt er noch offen in der Datei, wird er dabei verschlüsselt. */
export function readKey(dir: string): KeyPair {
  const stored = JSON.parse(readFileSync(join(dir, 'identity.json'), 'utf8')) as Partial<KeyPair & SealedPair>
  const pair = openPair(stored)
  if (stored.secret) writeKey(dir, pair)
  return pair
}

export const writeKey = (dir: string, pair: KeyPair): void => writeSecret(join(dir, 'identity.json'), { hinweis: HINT, ...sealPair(pair) })

/** Frühere eigene Schlüssel. Mit ihnen bleiben Nachrichten lesbar, die an einen anderen PC gingen. */
export const readFormerKeys = (dir: string): KeyPair[] => readJson<SealedPair[]>(join(dir, 'former.json'), []).flatMap((o) => {
  try {
    return [openPair(o)]
  } catch {
    // Ein unlesbarer früherer Schlüssel kostet nur einen Teil des Verlaufs, nicht den aktuellen Schlüssel.
    return []
  }
})

/** Alles, was ein anderer PC braucht, um dieselben Nachrichten zu lesen. Nur für den verschlüsselten Abgleich. */
export function exportKeys(dir: string): Values {
  const out: Values = {}
  if (!existsSync(join(dir, 'identity.json'))) return out
  out[IDENTITY] = { ...readKey(dir) }
  const former = readFormerKeys(dir).map((k) => ({ ...k }))
  if (former.length) out[FORMER] = former.sort((a, b) => (a.public < b.public ? -1 : 1))
  for (const [person, keys] of Object.entries(readJson<Trusted>(join(dir, 'trusted.json'), {}))) out[TRUSTED + person] = keys
  return out
}

/** Übernimmt Schlüssel von einem anderen PC. Eigene gehen dabei nie verloren. Gibt zurück, ob sich der aktuelle geändert hat. */
export function importKeys(dir: string, values: Values): boolean {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const given = values[IDENTITY]
  const next = isPair(given) ? check(given) : null
  let mine: KeyPair | null = null
  try {
    if (existsSync(join(dir, 'identity.json'))) mine = readKey(dir)
  } catch (e) {
    // Nicht mehr lesbar, etwa ohne den Geräteschlüssel: Der Stand aus dem Abgleich stellt ihn wieder her.
    if (!next) throw e
  }
  const replace = !!next && next.public !== mine?.public
  const current = replace ? next : mine

  const known = readFormerKeys(dir)
  const former = new Map(known.map((k) => [k.public, k]))
  const add = (k: unknown): void => { if (isPair(k)) former.set(k.public, check({ secret: k.secret, public: k.public })) }
  if (Array.isArray(values[FORMER])) values[FORMER].forEach(add)
  if (replace && mine) add(mine)
  if (current) former.delete(current.public)
  // Erst den alten sichern, dann ersetzen: Ein Absturz dazwischen kostet keinen Schlüssel.
  if (former.size !== known.length || known.some((k) => !former.has(k.public))) writeSecret(join(dir, 'former.json'), [...former.values()].map(sealPair))
  if (replace) writeKey(dir, next)

  const file = join(dir, 'trusted.json')
  const trusted = readJson<Trusted>(file, {})
  const merged = { ...trusted }
  for (const [id, keys] of Object.entries(values)) {
    if (!id.startsWith(TRUSTED) || !Array.isArray(keys)) continue
    const person = id.slice(TRUSTED.length)
    const list = keys.filter((k): k is string => typeof k === 'string')
    // Nur hier bekannte Schlüssel bleiben zum Lesen erhalten, aktuell ist der letzte aus dem Abgleich.
    if (/^[0-9a-f-]{32,36}$/.test(person)) merged[person] = [...(trusted[person] ?? []).filter((k) => !list.includes(k)), ...list]
  }
  if (!same(merged, trusted)) writeSecret(file, merged)
  return replace
}

/** Inhalt, den nur dieser PC lesen kann, etwa der zwischengespeicherte Abgleich */
export const sealLocal = (purpose: string, plain: string): string => b64(seal(deviceKey(), `navira local v1|${purpose}`, Buffer.from(plain)))
export const openLocal = (purpose: string, box: string): string => open(deviceKey(), `navira local v1|${purpose}`, unb64(box)).toString('utf8')
