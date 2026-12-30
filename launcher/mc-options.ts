import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { changeShared, readShared, replaceFile } from './shared-folder.ts'

/** Gehört zu diesem PC, dieser Version oder dieser Instanz */
const OWN = new Set([
  'resourcePacks', 'incompatibleResourcePacks', 'lastServer', 'fullscreenResolution', 'soundDevice',
  'overrideWidth', 'overrideHeight', 'preferredGraphicsBackend', 'glDebugVerbosity'
])
/** Der Standard hängt von der Minecraft-Version ab. Übertragen wird nur, was jemand selbst eingestellt hat. */
const VERSION_DEFAULTS: Record<string, string[]> = { 'key_key.navirasocials.open': ['key.keyboard.o', 'key.keyboard.k'] }
/** Stand der options.txt beim Start. Der Unterschied danach ist das, was im Spiel geändert wurde. */
const BASE = '.navira-options.json'

type Options = Record<string, string>

export function parseOptions(text: string): Options {
  const out: Options = {}
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at > 0) out[line.slice(0, at)] = line.slice(at + 1)
  }
  return out
}

const print = (options: Options): string => Object.entries(options).map(([k, v]) => `${k}:${v}\n`).join('')

/** Vor 1.13 hatten die Tasten Nummern statt Namen, das passt nicht zusammen. */
export function sharesOptions(mcVersion: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(mcVersion)
  return !!m && (Number(m[1]) > 1 || Number(m[2]) >= 13)
}

/** Art des Werts. Ändert Minecraft das Format einer Einstellung, passt der Wert der anderen Version nicht. */
const shape = (v: string): string =>
  v === 'true' || v === 'false' ? 'bool' : /^-?\d+(\.\d+)?$/.test(v) ? 'number' : v.startsWith('"') ? 'quoted' : v.startsWith('[') ? 'list' : 'text'

const shareable = (key: string, value: string): boolean => key !== 'version' && !OWN.has(key) && !VERSION_DEFAULTS[key]?.includes(value)

const read = (file: string): Options | null => (existsSync(file) ? parseOptions(readFileSync(file, 'utf8')) : null)

function share(changed: Options, version: string | undefined): void {
  if (!Object.keys(changed).length) return
  const newest = Math.max(Number(version) || 0, Number(readShared('minecraft.json').version) || 0)
  changeShared('minecraft.json', { ...changed, ...(newest ? { version: String(newest) } : {}) })
}

/** Übernimmt Änderungen aus der letzten Runde dieser Instanz in den gemeinsamen Stand. */
export function harvestOptions(gameDir: string): void {
  const baseFile = join(gameDir, BASE)
  if (!existsSync(baseFile)) return
  const now = read(join(gameDir, 'options.txt'))
  if (now) {
    const base = JSON.parse(readFileSync(baseFile, 'utf8')) as Options
    const shared = readShared('minecraft.json')
    const changed = Object.entries(now).filter(([key, value]) => {
      if (!shareable(key, value) || base[key] === value || shared[key] === value) return false
      return shared[key] === undefined || shape(String(shared[key])) === shape(value)
    })
    share(Object.fromEntries(changed), now.version)
  }
  rmSync(baseFile, { force: true })
}

/** Gibt es noch keinen gemeinsamen Stand, beginnt er mit dieser Instanz. */
export function seedOptions(gameDir: string): boolean {
  const now = read(join(gameDir, 'options.txt'))
  if (!now || Object.keys(readShared('minecraft.json')).length) return false
  share(Object.fromEntries(Object.entries(now).filter(([k, v]) => shareable(k, v))), now.version)
  return true
}

/** Bringt die options.txt einer Instanz vor dem Start auf den gemeinsamen Stand. */
export function applyOptions(gameDir: string): void {
  const file = join(gameDir, 'options.txt')
  const shared = readShared('minecraft.json')
  const next = read(file) ?? {}
  // Die höhere Nummer verhindert, dass Minecraft schon umgewandelte Werte noch einmal umwandelt.
  const version = Math.max(Number(next.version) || 0, Number(shared.version) || 0)
  for (const [key, value] of Object.entries(shared)) {
    if (typeof value === 'string' && !/[\r\n]/.test(key + value) && shareable(key, value)) next[key] = value
  }
  const { version: _, ...rest } = next
  if (!Object.keys(rest).length) return void writeFileSync(join(gameDir, BASE), '{}')
  replaceFile(file, print(version ? { version: String(version), ...rest } : rest))
  writeFileSync(join(gameDir, BASE), JSON.stringify(rest))
}
