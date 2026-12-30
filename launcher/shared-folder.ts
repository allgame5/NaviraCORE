import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Json, Values } from './sync-doc.ts'

/**
 * Der gemeinsame Ordner aller Navira-Mods und des Launchers:
 *
 *   design.json        Aussehen, das alle übernehmen (accent = Akzentfarbe)
 *   minecraft.json     Einstellungen und Tastenbelegung von Minecraft
 *   mods/<mod>.json    Einstellungen einer Mod
 *
 * Jede Datei ist ein flaches JSON-Objekt. Namen mit „local.“ am Anfang bleiben auf diesem PC, etwa das Mikrofon.
 */
export const sharedDir = (): string => process.env.NAVIRA_SHARED_DIR ?? join(homedir(), '.navira')

const FILE = /^(design|minecraft|mods\/[a-z0-9_-]{1,64})\.json$/
export const LOCAL = 'local.'

export function readShared(file: string): Values {
  try {
    const o = JSON.parse(readFileSync(join(sharedDir(), file), 'utf8')) as Json
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
  } catch {
    // Fehlt die Datei oder ist sie beschädigt, schreiben die Mods sie beim nächsten Ändern neu.
    return {}
  }
}

/** Ersetzt eine Datei in einem Schritt. Unter Windows kann eine Mod sie gerade lesen, dann kurz darauf noch einmal. */
export function replaceFile(path: string, content: string | Uint8Array, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, content, { mode })
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(temp, path)
    } catch (e) {
      if (attempt === 5) {
        rmSync(temp, { force: true })
        throw e
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}

/** Ändert nur die genannten Werte, alles andere in der Datei bleibt. */
export function changeShared(file: string, values: Values): void {
  if (!FILE.test(file)) throw new Error(`Unbekannte Datei: ${file}`)
  if (Object.keys(values).length) replaceFile(join(sharedDir(), file), JSON.stringify({ ...readShared(file), ...values }, null, 2))
}

export function sharedFiles(): string[] {
  let mods: string[] = []
  try {
    mods = readdirSync(join(sharedDir(), 'mods')).map((f) => `mods/${f}`)
  } catch { /* noch keine Mod gestartet */ }
  return ['design.json', 'minecraft.json', ...mods].filter((f) => FILE.test(f))
}

/** Alle abgleichbaren Werte als „datei.json#name“ */
export const readAllShared = (): Values =>
  Object.fromEntries(sharedFiles().flatMap((file) =>
    Object.entries(readShared(file)).filter(([key]) => !key.startsWith(LOCAL)).map(([key, v]) => [`${file}#${key}`, v])))

/** Schreibt Werte aus dem Abgleich. Gibt die Namen zurück, die nicht zu diesem Ordner gehören. */
export function writeAllShared(values: Values): string[] {
  const files = new Map<string, Values>()
  const other: string[] = []
  for (const [id, v] of Object.entries(values)) {
    const at = id.indexOf('#')
    const [file, key] = [id.slice(0, at), id.slice(at + 1)]
    if (at < 0 || !FILE.test(file) || !key || key.startsWith(LOCAL) || key === '__proto__') other.push(id)
    else files.set(file, { ...files.get(file), [key]: v })
  }
  for (const [file, v] of files) changeShared(file, v)
  return other
}
