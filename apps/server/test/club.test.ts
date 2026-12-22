// "Sign in with Futile Club": real app and Postgres, tokens signed with a local Ed25519 key (no network).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';

const envFile = new URL('../../../.env', import.meta.url);
for (const line of existsSync(envFile) ? readFileSync(envFile, 'utf8').split('\n') : []) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const { createApp } = await import('../src/app.ts');
const { sql } = await import('../src/db/client.ts');
const { createClubSso } = await import('../src/auth/club-sso.js');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test' };
const club = createClubSso({ client: 'croon', publicUrl: 'http://localhost:5198', fetchKeys: async () => ({ keys: [jwk] }) });
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(state: string, sub: string, name: string) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'EdDSA', kid: 'test' })}.${b64({ iss: 'https://club.futile.studio', aud: 'croon', sub, email: 'x@example.com', email_verified: true, name, nonce: state, iat: now, exp: now + 120, jti: randomUUID() })}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}

await sql`delete from users where username like 'clubtest_%'`;
const http = createServer(createApp({ club }));
await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
after(async () => {
  http.close();
  await sql`delete from users where username like 'clubtest_%'`;
  await sql.end();
});

function agent() {
  const jar = new Map<string, string>();
  let csrf = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': csrf }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(c)) jar.delete(kv.slice(0, i));
      else jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const j = await r.json().catch(() => ({}));
    if (j.csrfToken) csrf = j.csrfToken;
    return { status: r.status, location: r.headers.get('location'), body: j, jar };
  };
  /** start, then come back from Club with a token for this player. */
  const viaClub = async (sub: string, name: string, tamper = false, back = '') => {
    const s = await call('GET', `/auth/club/start${back && `?return=${encodeURIComponent(back)}`}`);
    const state = new URL(s.location!).searchParams.get('state')!;
    assert.equal(jar.get('club_sso_state'), state);
    return call('GET', `/auth/club/callback?state=${tamper ? 'x'.repeat(32) : state}&token=${token(state, sub, name)}`);
  };
  return { call, viaClub, me: async () => (await call('GET', '/api/auth/me')).body.user };
}

test('club: start redirects to Club with the state cookie', async () => {
  const a = agent();
  const s = await a.call('GET', '/auth/club/start');
  assert.equal(s.status, 303);
  const u = new URL(s.location!);
  assert.equal(u.origin + u.pathname, 'https://club.futile.studio/sso/authorize');
  assert.equal(u.searchParams.get('client'), 'croon');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:5198/auth/club/callback');
});

test('club: a bad state is refused and signs nobody in', async () => {
  const a = agent();
  const r = await a.viaClub(randomUUID(), 'clubtest_nobody', true);
  assert.equal(r.location, '/?club=failed');
  assert.equal(r.jar.has('club_sso_state'), false, 'state cookie cleared');
  assert.equal(await a.me(), null);
});

test('club: links the signed-in account, then signs it in by club_sub; a new player gets an account', async () => {
  const sub = randomUUID();
  const a = agent();
  await a.call('GET', '/api/csrf-token');
  assert.equal((await a.call('POST', '/api/auth/register', { username: 'clubtest_linker', password: 'velvet-lounge-42' })).status, 201);
  assert.equal((await a.viaClub(sub, 'Someone Else')).location, '/');
  assert.equal((await a.me()).username, 'clubtest_linker', 'still the same account');
  assert.equal((await a.me()).club, true);
  const b = agent();
  assert.equal((await b.viaClub(sub, 'Someone Else', false, '/r/ABCD?x=1')).location, '/r/ABCD?x=1', 'back where they started');
  assert.equal((await b.viaClub(sub, 'Someone Else', false, '//evil.example')).location, '/', 'never off-site');
  assert.equal((await b.me()).username, 'clubtest_linker', 'found by club_sub on a fresh browser');
  const c = agent();
  await c.viaClub(randomUUID(), 'clubtest_Zoë');
  const made = await c.me();
  assert.equal(made.username, 'clubtest_Zoe');
  assert.equal(made.displayName, 'clubtest_Zoë');
});
