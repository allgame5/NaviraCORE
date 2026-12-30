import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, loginHash } from '../src/app.js';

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
