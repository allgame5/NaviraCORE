import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, loginHash, playerKey } from '../src/app.js';

const KID = 'a'.repeat(32);
const box = (text) => Buffer.from(text.padEnd(40, '.'));

async function setup(t, options = {}) {
  const app = createApp({ dataDir: mkdtempSync(join(tmpdir(), 'core-')), offline: true, ...options });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());
  const nonce = async () => (await (await fetch(`${url}/login`, { method: 'POST' })).json()).nonce;
  const login = (n, name) => fetch(`${url}/login`, { method: 'POST', headers: { 'x-nonce': n, 'x-name': name } });
  const pc = async (name) => {
    const ready = await (await login(await nonce(), name)).json();
    const call = (method, path = '/sync', headers = {}, body) =>
      fetch(url + path, { method, headers: { authorization: `Bearer ${ready.token}`, ...headers }, body });
    return { ready, call, put: (base, text, kid = KID) => call('PUT', '/sync', { 'x-sync-base': String(base), 'x-sync-kid': kid }, box(text)) };
  };
  return { app, url, nonce, login, pc };
}

/** Liest Meldungen, bis eine passt. */
async function next(stream, type) {
  const reader = stream.body.getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('Leitung zu');
    text += Buffer.from(value).toString();
    const hit = text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.t === type);
    if (hit) { reader.releaseLock(); return hit; }
  }
}

test('speichern, lesen, Konflikt, andere PCs erfahren davon', async (t) => {
  const { pc } = await setup(t);
  const a = await pc('Anna'); const b = await pc('Anna');
  assert.equal(a.ready.rev, 0);
  assert.equal((await a.call('GET')).status, 404);
  const events = await b.call('GET', '/events');
  await next(events, 'hello');
  assert.deepEqual(await (await a.put(0, 'eins')).json(), { rev: 1 });
  assert.deepEqual(await (await b.call('GET', '/state')).json(), { rev: 1, kid: KID });
  assert.deepEqual(await next(events, 'changed'), { t: 'changed', rev: 1, kid: KID });
  const got = await b.call('GET');
  assert.equal(got.headers.get('x-sync-rev'), '1');
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), box('eins'));
  const late = await b.put(0, 'zu spät');
  assert.equal(late.status, 409);
  assert.deepEqual(await late.json(), { error: 'conflict', rev: 1, kid: KID });
  assert.equal((await b.put(1, 'zwei')).status, 200);
});

test('ein anderer Code überschreibt nichts, Löschen macht den Weg frei', async (t) => {
  const { pc } = await setup(t);
  const a = await pc('Anna');
  await a.put(0, 'eins');
  assert.equal((await (await a.put(1, 'fremd', 'b'.repeat(32))).json()).error, 'other_key');
  assert.equal((await a.call('DELETE')).status, 200);
  assert.equal((await a.put(0, 'neu', 'b'.repeat(32))).status, 200);
});

test('jeder sieht nur seine Daten, Grenzen gelten', async (t) => {
  const { pc, url } = await setup(t);
  const a = await pc('Anna'); const b = await pc('Ben');
  await a.put(0, 'geheim');
  assert.equal((await b.call('GET')).status, 404);
  assert.equal((await fetch(`${url}/sync`)).status, 401);
  assert.equal((await a.call('PUT', '/sync', { 'x-sync-base': '1', 'x-sync-kid': KID }, Buffer.alloc((1 << 20) + 1))).status, 413);
  assert.equal((await a.call('PUT', '/sync', { 'x-sync-base': '1', 'x-sync-kid': 'x' }, box('x'))).status, 400);
});

test('Anmeldung: jede Nummer gilt einmal, Mojang entscheidet, der Fingerabdruck zählt mit', async (t) => {
  const asked = [];
  const { nonce, login } = await setup(t, { pin: 'PIN', login: async (name, id) => { asked.push(id); return name === 'Anna' ? 'id1' : null; } });
  const n = await nonce();
  assert.equal((await login(n, 'Anna')).status, 200);
  assert.deepEqual(asked, [loginHash(n, 'PIN')]);
  assert.equal((await login(n, 'Anna')).status, 403);
  assert.equal((await login('erfunden', 'Anna')).status, 403);
  assert.equal((await login(await nonce(), 'Mallory')).status, 403);
  assert.equal((await login(await nonce(), 'kein name!')).status, 403);
});

test('nach dem Trennen gilt der Zugang nicht mehr, zu viele Anmeldungen werden gebremst', async (t) => {
  const { pc, nonce, url } = await setup(t);
  const a = await pc('Anna');
  const stop = new AbortController();
  const events = await fetch(`${url}/events`, { headers: { authorization: `Bearer ${a.ready.token}` }, signal: stop.signal });
  await next(events, 'hello');
  assert.equal((await a.call('GET')).status, 404);
  stop.abort();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await a.call('GET')).status, 401);
  for (let i = 0; i < 60; i++) await nonce().catch(() => {});
  assert.equal((await fetch(`${url}/login`, { method: 'POST' })).status, 429);
});

test('Navira-Logo: nur wer es zeigt, steht in der Liste', async (t) => {
  const { pc } = await setup(t, { playingMs: 300, listMs: 0 });
  const a = await pc('Anna'); const b = await pc('Ben');
  const key = (name) => playerKey(createHash('md5').update(`OfflinePlayer:${name}`).digest('hex')).toString('hex');
  const ask = async (who, show, have = '') => {
    const r = await who.call('POST', '/players', { 'x-show': show, 'x-have': have });
    return { status: r.status, tag: r.headers.get('x-tag'), keys: Buffer.from(await r.arrayBuffer()).toString('hex').match(/.{16}/g) ?? [] };
  };
  assert.deepEqual((await ask(a, '1')).keys, [key('Anna')]);
  const seen = await ask(b, '0'); // sieht andere, zeigt sich aber nicht
  assert.deepEqual(seen.keys, [key('Anna')]);
  assert.equal((await ask(b, '0', seen.tag)).status, 204);
  assert.deepEqual((await ask(b, '1')).keys, [key('Anna'), key('Ben')].sort());
  assert.deepEqual((await ask(a, '0')).keys, [key('Ben')]);
  await new Promise((r) => setTimeout(r, 350)); // Ben hat sich nicht mehr gemeldet
  assert.deepEqual((await ask(a, '0')).keys, []);
});

test('Navira-Logo: ohne Anmeldung keine Liste', async (t) => {
  const { url } = await setup(t);
  assert.equal((await fetch(`${url}/players`, { method: 'POST', headers: { 'x-show': '1' } })).status, 401);
});

test('eine Adresse belegt nicht alle Plätze', async (t) => {
  const { app, url } = await setup(t, { maxOpenPerIp: 3 });
  const { connect } = await import('node:net');
  const port = app.server.address().port;
  const idle = [1, 2, 3].map(() => connect(port, '127.0.0.1').on('error', () => {}));
  await new Promise((r) => setTimeout(r, 80));
  await assert.rejects(fetch(`${url}/health`));
  for (const s of idle) s.destroy();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await fetch(`${url}/health`)).status, 200);
});
