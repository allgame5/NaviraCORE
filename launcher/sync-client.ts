import type { SyncState } from './state.ts'
import { collect, merge, parseDoc, pendingValues, printDoc, same, sameDoc, type SyncDoc, type Values } from './sync-doc.ts'
import { plainUuid, type SyncKey } from './sync-crypto.ts'
import { loginHash, type Reply, type SyncServer } from './sync-server.ts'

const RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000]
const QUIET_MS = 1500

/** Letzter gemeinsamer Stand, damit Änderungen auch ohne Internet erkannt werden und später ankommen. */
export interface SyncMemory {
  uuid: string
  kid: string
  rev: number
  entries: SyncDoc
  /** Enthält Änderungen, die der Server noch nicht hat. */
  dirty: boolean
  /** Werte, die auf diesem PC gerade nicht übernommen werden konnten */
  held: string[]
}

export interface SyncHost {
  server: SyncServer
  uuid: string
  /** Bestätigt diese Server-ID bei Mojang und gibt den Spielernamen zurück. Der Zugang geht nur an Mojang. */
  login(serverId: string): Promise<string>
  key(): SyncKey | null
  load(): SyncMemory | null
  save(memory: SyncMemory): void
  readLocal(): Values
  /** Gibt die Namen zurück, die noch warten müssen. */
  writeLocal(values: Values): string[]
  state(s: SyncState): void
  /** Auf dem Server liegt nichts mehr: Der Abgleich wurde auf einem anderen PC gelöscht. */
  erased(): void
  warn(text: string): void
}

/** Hält die Verbindung zum Speicher und gleicht ab, sobald sich hier oder dort etwas ändert. */
export class SyncClient {
  readonly #host: SyncHost
  #abort = new AbortController()
  #token = ''
  #remote = { rev: 0, kid: '' }
  #failures = 0
  #wake = (): void => {}
  #retry: NodeJS.Timeout | null = null
  #quiet: NodeJS.Timeout | null = null
  #queue: Promise<void> = Promise.resolve()
  #closed = false
  #state: SyncState = { status: 'connecting', remote: false, last: null }

  constructor(host: SyncHost) {
    this.#host = host
  }

  get state(): SyncState { return this.#state }
  get remote(): { rev: number; kid: string } { return this.#remote }
  get connected(): boolean { return this.#token !== '' }

  #publish(patch: Partial<SyncState>): void {
    if (this.#closed) return
    this.#state = { ...this.#state, ...patch }
    this.#host.state(this.#state)
  }

  connect(): void {
    void this.#stay()
  }

  /** Anmelden, abgleichen und zuhören. Reißt die Verbindung ab, beginnt es nach einer Pause von vorn. */
  async #stay(): Promise<void> {
    while (!this.#closed) {
      this.#publish({ status: 'connecting' })
      try {
        await this.#login()
        this.#failures = 0
        const listening = this.#host.server.listen(this.#token, this.#abort.signal, (o) => {
          if (o.t !== 'changed') return
          this.#remote = { rev: Number(o.rev), kid: String(o.kid) }
          void this.run()
        })
        // Ein Abbruch während des Abgleichs wird erst danach ausgewertet.
        listening.catch(() => {})
        await this.run()
        await listening
      } catch (e) {
        if (!this.#closed) this.#host.warn((e as Error).message)
      }
      this.#token = ''
      if (this.#closed) return
      this.#publish({ status: 'failed' })
      await new Promise<void>((resolve) => {
        this.#wake = resolve
        this.#retry = setTimeout(resolve, RETRY_MS[Math.min(this.#failures++, RETRY_MS.length - 1)]!)
      })
    }
  }

  async #login(): Promise<void> {
    const { server } = this.#host
    const { nonce } = JSON.parse((await server.request('POST', '/login')).body.toString()) as { nonce: string }
    const name = await this.#host.login(loginHash(nonce, server.pin))
    const res = await server.request('POST', '/login', { 'x-nonce': nonce, 'x-name': name })
    if (res.status !== 200) throw new Error(`Sync: Anmeldung abgelehnt (${res.status})`)
    const o = JSON.parse(res.body.toString()) as { token: string; rev: number; kid: string }
    this.#token = o.token
    this.#remote = { rev: o.rev, kid: o.kid }
  }

  close(): void {
    this.#closed = true
    this.#token = ''
    if (this.#retry) clearTimeout(this.#retry)
    if (this.#quiet) clearTimeout(this.#quiet)
    this.#abort.abort()
    this.#wake()
  }

  /** Auf diesem PC hat sich vielleicht etwas geändert. Mehrere Änderungen kurz nacheinander gehen zusammen hinaus. */
  poke(): void {
    if (this.#closed) return
    if (this.#quiet) clearTimeout(this.#quiet)
    this.#quiet = setTimeout(() => void this.run(), QUIET_MS)
  }

  /** Immer nur ein Abgleich zur selben Zeit */
  run(): Promise<void> {
    this.#queue = this.#queue.then(() => (this.#closed ? undefined : this.#sync())).catch((e: Error) => {
      this.#host.warn(e.message)
      this.#publish({ status: 'failed' })
    })
    return this.#queue
  }

  async #sync(): Promise<void> {
    const key = this.#host.key()
    this.#publish({ remote: this.#remote.rev > 0 })
    if (!key) return this.connected ? this.#publish({ status: 'setup' }) : undefined

    const saved = this.#host.load()
    let memory = saved?.uuid === plainUuid(this.#host.uuid) && saved.kid === key.kid ? saved : null
    if (memory) memory = this.#gather(memory)
    if (!this.connected) return

    for (let attempt = 0; attempt < 6; attempt++) {
      const { rev, kid } = this.#remote
      if (rev > 0 && kid !== key.kid) return this.#publish({ status: 'wrongCode' })
      if (rev === 0 && memory && memory.rev > 0) return this.#host.erased()

      let theirs: SyncDoc
      if (rev === 0) theirs = {}
      else if (memory && memory.rev === rev && !memory.dirty) theirs = memory.entries
      else {
        const doc = await this.#pull(key)
        if (!doc) continue
        theirs = doc
      }
      // Ein neuer PC übernimmt zuerst alles vom Server. Seine Standardwerte dürfen nichts überschreiben.
      const base: SyncMemory = { uuid: plainUuid(this.#host.uuid), kid: key.kid, rev: this.#remote.rev, dirty: false, held: [], entries: memory ? merge(memory.entries, theirs) : theirs }
      const local = this.#host.readLocal()
      base.held = this.#host.writeLocal(pendingValues(local, base.entries))
        // Werte, die nur die Mod oder nur der Launcher kennt, warten bloß, wenn sie neu sind.
        .filter((k) => k in local || memory?.held.includes(k) || !same(memory?.entries[k]?.v, base.entries[k]!.v))
      const next = collect(this.#host.readLocal(), base.entries, Date.now(), new Set(base.held))

      if (sameDoc(next, theirs)) {
        this.#host.save({ ...base, entries: next })
        return this.#publish({ status: 'ready', remote: rev > 0, last: Date.now() })
      }
      memory = { ...base, entries: next, dirty: true }
      this.#host.save(memory)
      if (await this.#push(key, next)) {
        this.#host.save({ ...memory, rev: this.#remote.rev, dirty: false })
        return this.#publish({ status: 'ready', remote: true, last: Date.now() })
      }
    }
    throw new Error('Der Stand auf dem Server ändert sich zu schnell.')
  }

  /** Merkt sich Änderungen mit ihrem Zeitpunkt, auch wenn der Server gerade nicht erreichbar ist. */
  #gather(memory: SyncMemory): SyncMemory {
    const entries = collect(this.#host.readLocal(), memory.entries, Date.now(), new Set(memory.held))
    if (sameDoc(entries, memory.entries)) return memory
    const next = { ...memory, entries, dirty: true }
    this.#host.save(next)
    return next
  }

  #request(method: string, headers: Record<string, string> = {}, body?: Uint8Array): Promise<Reply> {
    return this.#host.server.request(method, '/sync', { authorization: `Bearer ${this.#token}`, ...headers }, body)
  }

  async #pull(key: SyncKey): Promise<SyncDoc | null> {
    const res = await this.#request('GET')
    if (res.status === 404) {
      this.#remote = { rev: 0, kid: '' }
      return null
    }
    if (res.status !== 200) throw new Error(`Sync: Laden fehlgeschlagen (${res.status})`)
    this.#remote = { rev: Number(res.headers['x-sync-rev']), kid: String(res.headers['x-sync-kid']) }
    return this.#remote.kid === key.kid ? parseDoc(key.open(this.#remote.rev, res.body)) : null
  }

  async #push(key: SyncKey, entries: SyncDoc): Promise<boolean> {
    const { rev } = this.#remote
    const res = await this.#request('PUT', { 'x-sync-base': String(rev), 'x-sync-kid': key.kid }, key.seal(rev + 1, printDoc(entries)))
    const answer = JSON.parse(res.body.toString()) as { rev?: number; kid?: string }
    if (res.status === 409) {
      this.#remote = { rev: Number(answer.rev), kid: String(answer.kid) }
      return false
    }
    if (res.status !== 200) throw new Error(`Sync: Speichern fehlgeschlagen (${res.status})`)
    this.#remote = { rev: Number(answer.rev), kid: key.kid }
    return true
  }

  /** Löscht den Stand auf dem Server. */
  async erase(): Promise<void> {
    const res = await this.#request('DELETE')
    if (res.status !== 200) throw new Error(`Sync: Löschen fehlgeschlagen (${res.status})`)
    this.#remote = { rev: 0, kid: '' }
  }
}
