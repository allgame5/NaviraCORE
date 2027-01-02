import http from 'node:http';
import https from 'node:https';
import { createHash, randomBytes } from 'node:crypto';
import { openDb } from './db.js';

export const MAX_DOC_BYTES = 1 << 20;
const MIN_DOC_BYTES = 28; // Startwert und Prüfsumme
const MAX_SESSIONS = 8; // PCs gleichzeitig je Person
const MAX_NONCES = 5000;
const NONCE_MS = 60_000;
/** So lange darf ein Zugang ohne offene Leitung bestehen. */
const IDLE_MS = 5 * 60_000;
/** Wer sich so lange nicht gemeldet hat, spielt nicht mehr. Die Mod meldet sich alle 30 Sekunden. */
const PLAYING_MS = 90_000;
const MAX_PER_IP = 60; // Anmeldeschritte je Minute
const MAX_OPEN_PER_IP = 60; // offene Leitungen gleichzeitig

/** Hinter einer IPv6-Leitung stecken unzählige Adressen. Gezählt wird deshalb das Netz, nicht die einzelne Adresse. */
export function netOf(ip) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const full = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}

/** Muss exakt so auch im Launcher stehen (sync-server.ts). Der Fingerabdruck bindet die Anmeldung an genau diesen Server. */
export const loginHash = (nonce, pin) => createHash('sha1').update(`naviracore|${nonce}|${pin}`).digest('hex');

/** Kurze Prüfsumme statt der UUID, muss exakt so auch in der Mod stehen (Players.java). Wer eine UUID kennt, findet sie damit wieder, auslesen lässt sich keine. */
export const playerKey = (id) => createHash('sha256').update(`naviracore|player|${id}`).digest().subarray(0, 8);

async function mojangLogin(name, serverId) {
  const url = `https://sessionserver.mojang.com/session/minecraft/hasJoined?username=${encodeURIComponent(name)}&serverId=${serverId}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (res.status !== 200) return null;
  return (await res.json())?.id ?? null;
}
const offlineLogin = async (name) => createHash('md5').update(`OfflinePlayer:${name}`).digest('hex');

/**
 * Speicher für die Einstellungen einer Person: genau ein Dokument, auf dem PC verschlüsselt.
 * Der Server kennt weder Inhalt noch Schlüssel. kid ist nur eine Kennung des Schlüssels, damit
 * niemand mit einem anderen Sync-Code die vorhandenen Daten überschreibt.
 */
export function createApp({ dataDir, offline = false, tls = null, pin = '', login = offline ? offlineLogin : mojangLogin, beatMs = 25_000, playingMs = PLAYING_MS, listMs = 2000, maxOpenPerIp = MAX_OPEN_PER_IP }) {
  const db = openDb(dataDir);
  const nonces = new Map(); // nonce -> Ablauf
  const sessions = new Map(); // token -> {id, token, res, seen, writes}
  const attempts = new Map(); // IP -> Anmeldeschritte in dieser Minute

  let playing = { at: 0, tag: '', body: Buffer.alloc(0) }; // Spieler mit Navira-Logo, höchstens alle listMs neu gesammelt

  const current = (id) => db.get('SELECT rev, kid, box FROM vaults WHERE user=?', id);
  const state = (row) => ({ rev: row?.rev ?? 0, kid: row?.kid ?? '' });
  const reply = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const drop = (s) => { sessions.delete(s.token); s.res?.end(); };
  const sessionsOf = (id) => [...sessions.values()].filter((s) => s.id === id);

  async function onLogin(req, res) {
    const ip = netOf(req.socket.remoteAddress ?? '');
    const n = (attempts.get(ip) ?? 0) + 1;
    attempts.set(ip, n);
    if (n > MAX_PER_IP) return reply(res, 429, { error: 'slow_down' });

    const nonce = req.headers['x-nonce'];
    if (!nonce) {
      if (nonces.size >= MAX_NONCES) return reply(res, 503, { error: 'busy' });
      const fresh = randomBytes(20).toString('hex');
      nonces.set(fresh, Date.now() + NONCE_MS);
      return reply(res, 200, { nonce: fresh });
    }
    const valid = nonces.get(nonce) > Date.now();
    nonces.delete(nonce); // gilt nur einmal
    const name = String(req.headers['x-name'] ?? '');
    if (!valid || !/^\w{1,16}$/.test(name)) return reply(res, 403, { error: 'login_failed' });
    let id = null;
    try { id = await login(name, loginHash(nonce, pin)); } catch (e) { console.error('login', e.message); }
    if (!id) return reply(res, 403, { error: 'login_failed' });

    // Der älteste PC ohne offene Leitung macht Platz.
    const mine = sessionsOf(id);
    if (mine.length >= MAX_SESSIONS) {
      const old = mine.filter((s) => !s.res).sort((a, b) => a.seen - b.seen)[0];
      if (!old) return reply(res, 429, { error: 'too_many_devices' });
      drop(old);
    }
    const s = { id, token: randomBytes(24).toString('hex'), res: null, seen: Date.now(), shown: 0, writes: { n: 20, t: Date.now() } };
    sessions.set(s.token, s);
    reply(res, 200, { token: s.token, ...state(current(id)) });
  }

  /** Offene Leitung, über die der PC von Änderungen erfährt. Endet sie, gilt sein Zugang nicht mehr. */
  function onEvents(s, req, res) {
    s.res?.end();
    s.res = res;
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    res.write(`${JSON.stringify({ t: 'hello' })}\n`);
    req.socket.setTimeout(0);
    res.on('close', () => { if (s.res === res) sessions.delete(s.token); });
  }

  /** Die anderen PCs derselben Person holen sich den neuen Stand. */
  function announce(from) {
    const line = `${JSON.stringify({ t: 'changed', ...state(current(from.id)) })}\n`;
    for (const s of sessionsOf(from.id)) if (s !== from) s.res?.write(line);
  }

  function mayWrite({ writes }) {
    const now = Date.now();
    writes.n = Math.min(20, writes.n + (now - writes.t) / 2000);
    writes.t = now;
    return writes.n >= 1 && writes.n-- >= 1;
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_DOC_BYTES) return null;
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  async function onSync(s, req, res) {
    if (req.method === 'GET') {
      const row = current(s.id);
      if (!row) return reply(res, 404, { error: 'empty' });
      const box = Buffer.from(row.box);
      res.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': box.length,
        'cache-control': 'no-store', 'x-sync-rev': row.rev, 'x-sync-kid': row.kid,
      });
      return res.end(box);
    }
    if (req.method !== 'PUT' && req.method !== 'DELETE') return reply(res, 405, { error: 'method' });
    if (!mayWrite(s)) return reply(res, 429, { error: 'slow_down' });

    if (req.method === 'DELETE') {
      db.run('DELETE FROM vaults WHERE user=?', s.id);
      reply(res, 200, { rev: 0 });
      return announce(s);
    }
    const base = Number(req.headers['x-sync-base']);
    const kid = String(req.headers['x-sync-kid'] ?? '');
    if (!Number.isSafeInteger(base) || base < 0 || !/^[0-9a-f]{32}$/.test(kid)) return reply(res, 400, { error: 'bad_request' });
    const box = await readBody(req);
    if (!box) { res.setHeader('connection', 'close'); return reply(res, 413, { error: 'too_large' }); }
    if (box.length < MIN_DOC_BYTES) return reply(res, 400, { error: 'bad_request' });

    // Ab hier ohne await: Zwischen Prüfen und Schreiben kommt niemand dazwischen.
    const now = current(s.id);
    if (now && now.kid !== kid) return reply(res, 409, { error: 'other_key', ...state(now) });
    if ((now?.rev ?? 0) !== base) return reply(res, 409, { error: 'conflict', ...state(now) });
    db.run(`INSERT INTO vaults(user,rev,kid,box,updated) VALUES(?,?,?,?,?)
      ON CONFLICT(user) DO UPDATE SET rev=excluded.rev, box=excluded.box, updated=excluded.updated`,
      s.id, base + 1, kid, box, Date.now());
    reply(res, 200, { rev: base + 1 });
    announce(s);
  }

  function playersNow() {
    const now = Date.now();
    if (now - playing.at < listMs) return playing;
    const ids = new Set();
    for (const s of sessions.values()) if (now - s.shown < playingMs) ids.add(s.id);
    const body = Buffer.concat([...ids].map(playerKey).sort(Buffer.compare));
    playing = { at: now, tag: createHash('sha256').update(body).digest('hex').slice(0, 16), body };
    return playing;
  }

  /** Wer gerade mit Navira spielt. x-show: 1 nimmt den eigenen Spieler auf, alles andere heraus. Nichts davon wird gespeichert. */
  function onPlayers(s, req, res) {
    const shown = req.headers['x-show'] === '1';
    if (shown !== s.shown > 0) playing.at = 0;
    s.shown = shown ? Date.now() : 0;
    const { tag, body } = playersNow();
    if (req.headers['x-have'] === tag) { res.writeHead(204, { 'cache-control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'cache-control': 'no-store', 'x-tag': tag });
    res.end(body);
  }

  async function onHttp(req, res) {
    const path = req.url.split('?')[0];
    if (path === '/health') return reply(res, 200, { ok: true });
    if (path === '/login' && req.method === 'POST') return onLogin(req, res);
    const s = sessions.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!s) return reply(res, 401, { error: 'unauthorized' });
    s.seen = Date.now();
    if (path === '/events' && req.method === 'GET') return onEvents(s, req, res);
    if (path === '/state' && req.method === 'GET') return reply(res, 200, state(current(s.id)));
    if (path === '/players' && req.method === 'POST') return onPlayers(s, req, res);
    if (path === '/sync') return onSync(s, req, res);
    reply(res, 404, { error: 'not_found' });
  }

  const handle = (req, res) => {
    onHttp(req, res).catch((e) => {
      if (!req.destroyed) console.error('http', e);
      if (!res.headersSent) reply(res, 500, { error: 'server' }); else res.destroy();
    });
  };
  const options = { requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 8192 };
  const server = tls ? https.createServer({ ...options, ...tls, minVersion: 'TLSv1.3', handshakeTimeout: 10_000 }, handle) : http.createServer(options, handle);
  server.maxConnections = 2000;
  // Zählt schon vor TLS: Sonst könnte eine einzige Adresse alle Plätze belegen, ohne sich je anzumelden.
  const open = new Map(); // IP -> offene Leitungen
  server.on('connection', (socket) => {
    const ip = netOf(socket.remoteAddress ?? '');
    const n = (open.get(ip) ?? 0) + 1;
    if (n > maxOpenPerIp) return socket.destroy();
    open.set(ip, n);
    socket.once('close', () => { const left = open.get(ip) - 1; if (left) open.set(ip, left); else open.delete(ip); });
  });

  const beat = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) if (s.res) s.res.write('\n'); else if (now - s.seen > IDLE_MS) drop(s);
    for (const [nonce, end] of nonces) if (end < now) nonces.delete(nonce);
  }, beatMs);
  const minute = setInterval(() => attempts.clear(), 60_000);

  return {
    server, db,
    async close() {
      clearInterval(beat);
      clearInterval(minute);
      for (const s of [...sessions.values()]) drop(s);
      await new Promise((r) => { server.close(r); server.closeAllConnections(); });
      db.close();
    },
  };
}
