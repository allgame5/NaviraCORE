export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type Values = Record<string, Json>
/** v = Wert, t = Zeitpunkt der letzten Änderung */
export type SyncDoc = Record<string, { v: Json; t: number }>

/** Unabhängig von der Reihenfolge der Felder, damit gleiche Inhalte auch als gleich gelten. */
const text = (v: Json): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)

export const same = (a: Json | undefined, b: Json | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && text(a) === text(b))

/** Übernimmt, was sich auf diesem PC geändert hat. Fehlende Werte gelten nicht als gelöscht. */
export function collect(local: Values, doc: SyncDoc, now: number, skip: ReadonlySet<string> = new Set()): SyncDoc {
  const next = { ...doc }
  for (const [key, v] of Object.entries(local)) {
    const known = doc[key]
    if (skip.has(key) || (known && same(known.v, v))) continue
    // Immer neuer als der ersetzte Stand, auch wenn die Uhr dieses PCs nachgeht.
    next[key] = { v, t: Math.max(now, (known?.t ?? 0) + 1) }
  }
  return next
}

/** Je Einstellung gewinnt die jüngere Änderung. Das Ergebnis hängt nicht von der Reihenfolge ab. */
export function merge(a: SyncDoc, b: SyncDoc): SyncDoc {
  const out = { ...a }
  for (const [key, theirs] of Object.entries(b)) {
    const mine = out[key]
    if (!mine || theirs.t > mine.t || (theirs.t === mine.t && text(theirs.v) > text(mine.v))) out[key] = theirs
  }
  return out
}

export const sameDoc = (a: SyncDoc, b: SyncDoc): boolean => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => b[k] && a[k]!.t === b[k].t && same(a[k]!.v, b[k].v))
}

/** Was auf diesem PC noch anders ist als im gemeinsamen Stand */
export const pendingValues = (local: Values, doc: SyncDoc): Values =>
  Object.fromEntries(Object.entries(doc).filter(([key, e]) => !same(local[key], e.v)).map(([key, e]) => [key, e.v]))

export function parseDoc(raw: string): SyncDoc {
  const o = JSON.parse(raw) as { format?: unknown; entries?: unknown }
  if (o.format !== 1 || !o.entries || typeof o.entries !== 'object') throw new Error('Unbekanntes Format')
  return Object.fromEntries(Object.entries(o.entries as SyncDoc).filter(([, e]) => e && Number.isFinite(e.t) && e.v !== undefined))
}

export const printDoc = (entries: SyncDoc): string => JSON.stringify({ format: 1, entries })
