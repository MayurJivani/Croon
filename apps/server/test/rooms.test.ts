// End to end: the real app on a random port, real Postgres, several Socket.IO clients in one room.
// Needs DATABASE_URL (docker compose up -d db). A fake clock drives the room's timers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';

const envFile = new URL('../../../.env', import.meta.url);
for (const line of existsSync(envFile) ? readFileSync(envFile, 'utf8').split('\n') : []) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
process.env.NODE_ENV = 'test';
process.env.WARM_LYRICS = '0';
process.env.LOG_LEVEL = 'silent';
process.env.YOUTUBE_API_KEY ||= 'test-only'; // video search is answered by a stub below, never by Google

const { io: client } = await import('socket.io-client');
const { createApp } = await import('../src/app.ts');
const { attachRealtime, createRoom, closeRoom } = await import('../src/realtime.ts');
const { loadCatalogState } = await import('../src/services/catalog.ts');
const { sql } = await import('../src/db/client.ts');
const { compile, houseSong } = await import('../../../packages/core/src/houseband.ts');
const { targets } = await import('../../../packages/core/src/lyrics.ts');
const { positionAt } = await import('../../../packages/core/src/timeline.ts');

await loadCatalogState();
await sql`delete from users where username like 'test_%'`;
const http = createServer(createApp());
const ioServer = attachRealtime(http);
await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
const sockets: ReturnType<typeof client>[] = [];
after(async () => {
  for (const s of sockets) s.close();
  await ioServer.close();
  await sql`delete from users where username like 'test_%'`;
  await sql.end();
});

/** A tiny cookie-keeping HTTP client with CSRF. */
function agent() {
  const jar = new Map<string, string>();
  let csrf = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': csrf },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const j = await r.json().catch(() => ({}));
    if (j.csrfToken) csrf = j.csrfToken;
    return { status: r.status, body: j };
  };
  return { call, cookie: () => [...jar].map(([k, v]) => `${k}=${v}`).join('; '), init: () => call('GET', '/api/csrf-token') };
}

// Manual clock: timers fire only when the test advances time.
let now = Date.now();
const timers: { at: number; fn: () => void; id: number }[] = [];
let tid = 0;
const clock = {
  now: () => now,
  set: (fn: () => void, ms: number) => (timers.push({ at: now + ms, fn, id: ++tid }), tid),
  clear: (h: unknown) => {
    const i = timers.findIndex((t) => t.id === h);
    if (i >= 0) timers.splice(i, 1);
  },
};
async function advance(ms: number) {
  now += ms;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    if (!timers.length || timers[0].at > now) break;
    timers.shift()!.fn();
  }
  await new Promise((r) => setTimeout(r, 60));
}

type View = { phase: string; hostPid: string; queue: { id: string; song: { key: string } }[]; current: { entryId: string; singers: string[]; song: { title: string; duration: number }; timeline: { playing: boolean; anchorAt: number; anchorPos: number }; scores: Record<string, { total: number; kind: string }>; result: unknown; skipVotes: string[] } | null; participants: { pid: string; role: string; connected: boolean; mic: string }[]; next: { singers: string[]; needsMic: boolean; waiting: string[] } | null; board: { pid: string; best: number }[] };

function connect(cookie = '') {
  const s = client(base, { transports: ['websocket'], extraHeaders: { cookie }, forceNew: true });
  sockets.push(s);
  const state: { view: View | null; kicked: boolean } = { view: null, kicked: false };
  s.on('room', (v: View) => (state.view = v));
  s.on('kicked', () => (state.kicked = true));
  const emit = (ev: string, data: unknown = {}) => new Promise<{ error?: string; [k: string]: unknown }>((r) => s.emit(ev, data, r));
  return { s, state, emit };
}
const avatar = { glyph: 'mic', color: '#ff4f2e' };
const settle = () => new Promise((r) => setTimeout(r, 80));

test('accounts: register, me, login, wrong password, recovery code reset', async () => {
  const a = agent();
  await a.init();
  const reg = await a.call('POST', '/api/auth/register', { username: 'test_ann', password: 'velvet-lounge-42' });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.match(reg.body.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/);
  assert.equal((await a.call('GET', '/api/auth/me')).body.user.username, 'test_ann');
  assert.equal((await a.call('POST', '/api/auth/register', { username: 'test_bob', password: '12345678' })).status, 400, 'guessable password refused');
  const b = agent();
  await b.init();
  assert.equal((await b.call('POST', '/api/auth/login', { username: 'test_ann', password: 'nope-nope-nope' })).status, 401);
  assert.equal((await b.call('POST', '/api/auth/login', { username: 'TEST_ANN', password: 'velvet-lounge-42' })).status, 200);
  const rec = await b.call('POST', '/api/auth/recover', { username: 'test_ann', recoveryCode: reg.body.recoveryCode.toLowerCase(), newPassword: 'neon-cassette-77' });
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.notEqual(rec.body.recoveryCode, reg.body.recoveryCode, 'a used recovery code is replaced');
  assert.equal((await b.call('POST', '/api/auth/recover', { username: 'test_ann', recoveryCode: reg.body.recoveryCode, newPassword: 'another-pass-99' })).status, 401, 'old code is spent');
  const noCsrf = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: b.cookie() } });
  assert.equal(noCsrf.status, 403, 'state change without CSRF token refused');
});

test('library: search by title, artist, lyrics; filters; song page', async () => {
  const a = agent();
  await a.init();
  const s1 = await a.call('GET', '/api/songs/search?q=amazing&field=title');
  assert.equal(s1.body.songs[0].key, 'hb:amazing-grace');
  const s0 = await a.call('GET', '/api/songs/search?q=clementine&playable=1');
  assert.equal(s0.body.songs[0].key, 'hb:clementine', 'a title match beats a popular song that only has the word in its lyrics');
  const s2 = await a.call('GET', '/api/songs/search?q=wretch%20like%20me&field=lyrics');
  assert.equal(s2.body.songs[0].key, 'hb:amazing-grace', 'lyric search finds house band text');
  const s3 = await a.call('GET', '/api/songs/search?q=arijit&field=artist&playable=1');
  assert.ok(s3.body.songs.length > 0 && s3.body.songs.every((x: { sources: unknown[] }) => x.sources.length > 0));
  const s4 = await a.call('GET', '/api/songs/search?scored=1&language=ja');
  assert.ok(s4.body.songs.some((x: { key: string }) => x.key === 'hb:sakura-sakura'));
  const home = await a.call('GET', '/api/songs/home');
  assert.ok(home.body.trending.length > 0 && home.body.crates.length > 5 && home.body.weekly.song);
  const page = await a.call('GET', '/api/songs/hb:silent-night');
  assert.equal(page.body.song.scoring, 'full');
  assert.equal((await a.call('GET', '/api/songs/dz:531950')).body.song.hasBurnedLyrics, true, 'a karaoke video brings its own lyrics');
  assert.ok(page.body.rights);
  assert.equal((await a.call('GET', '/api/songs/dz:nope')).status, 404);
});

test('room: four clients, fair queue, shared timeline, server scoring, late join, reconnect, vote skip, kick', async () => {
  const ann = agent();
  await ann.init();
  await ann.call('POST', '/api/auth/login', { username: 'test_ann', password: 'neon-cassette-77' });

  const { room, hostToken } = createRoom({ name: 'Test night', kind: 'party' }, clock);
  const host = connect();
  const a = connect(ann.cookie());
  const b = connect();
  const stage = connect();
  const jh = await host.emit('join', { code: room.code, name: 'Host', avatar, token: hostToken });
  assert.ok(jh.ok, JSON.stringify(jh));
  const ja = await a.emit('join', { code: room.code, name: 'Ann', avatar });
  const jb = await b.emit('join', { code: room.code, name: 'Bob', avatar });
  await stage.emit('join', { code: room.code, name: 'Stage', avatar, stage: true });
  const [hostPid, annPid, bobPid] = [jh.pid, ja.pid, jb.pid] as string[];
  assert.equal(room.hostPid, hostPid);
  assert.equal((await b.emit('join', { code: 'ZZZZ', name: 'Bob', avatar })).error?.startsWith('No room'), true);

  // Clock sync answers with server time.
  const t = await new Promise<number>((r) => a.s.emit('time', null, r));
  assert.ok(Math.abs(t - Date.now()) < 1000);

  // Fair queue: Ann queues two, Bob one; Bob's lands between Ann's.
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:twinkle-twinkle', mode: 'solo' })).ok);
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:clementine', mode: 'solo' })).ok);
  assert.ok((await b.emit('queueAdd', { songKey: 'hb:jingle-bells', mode: 'solo' })).ok);
  assert.equal((await b.emit('queueAdd', { songKey: 'hb:jingle-bells', mode: 'solo' })).error, 'That song is already in the queue.');
  assert.equal((await b.emit('control', { action: 'start' })).error, 'Only the host can do that.');
  assert.equal((await a.emit('queueAdd', { songKey: 'dz:999', mode: 'solo' })).error, 'Song not found.');
  await settle();
  assert.deepEqual(stage.state.view!.queue.map((q) => q.song.key), ['hb:twinkle-twinkle', 'hb:jingle-bells', 'hb:clementine']);

  // The room shows who still has no mic, but never waits for one; only the host can start.
  await settle();
  assert.deepEqual(stage.state.view!.next, { singers: [annPid], needsMic: true, waiting: [annPid] });
  assert.ok((await a.emit('micStatus', { status: 'ready' })).ok);
  assert.equal((await stage.emit('micStatus', { status: 'ready' })).error, 'The stage screen does not sing.');
  await settle();
  assert.deepEqual(stage.state.view!.next!.waiting, []);
  assert.equal(stage.state.view!.participants.find((p) => p.pid === annPid)!.mic, 'ready');
  assert.equal((await b.emit('control', { action: 'start' })).error, 'Only the host can do that.');

  // Start: announce, then the house band begins on a shared timeline.
  assert.ok((await host.emit('control', { action: 'start' })).ok);
  await settle();
  assert.equal(stage.state.view!.phase, 'announce');
  await advance(5300);
  for (const c of [host, a, b, stage]) assert.equal(c.state.view!.phase, 'playing');
  const tl = stage.state.view!.current!.timeline;
  assert.deepEqual(a.state.view!.current!.timeline, tl, 'every client holds the same timeline');
  assert.ok(tl.playing && tl.anchorAt > now, 'lead-in so all devices start together');

  // A late joiner gets the live song and can work out the position.
  const c = connect();
  await c.emit('join', { code: room.code, name: 'Cat', avatar });
  await settle();
  assert.equal(c.state.view!.current!.entryId, stage.state.view!.current!.entryId);
  assert.ok(positionAt(c.state.view!.current!.timeline, now + 10_000) > 8);

  // Pause and seek are host-only and move everyone's clock.
  await host.emit('control', { action: 'pause' });
  await settle();
  assert.equal(b.state.view!.current!.timeline.playing, false);
  await host.emit('control', { action: 'seek', pos: 0 });
  await host.emit('control', { action: 'play' });
  await settle();
  assert.equal(b.state.view!.current!.timeline.playing, true);

  // Reconnect with the token keeps the same seat.
  const a2 = connect(ann.cookie());
  const rj = await a2.emit('join', { code: room.code, name: 'Ann', avatar, token: ja.token });
  assert.equal(rj.pid, annPid);

  // Ann sings it perfectly: the phone sends pitch frames, the server scores and saves them.
  const song = compile(houseSong('twinkle-twinkle')!);
  const frames: [number, number][] = [];
  for (const n of targets(song.lyrics)) for (let x = n.t; x < n.t + n.d; x += 0.05) frames.push([x, n.note]);
  const entryId = stage.state.view!.current!.entryId;
  assert.ok((await a2.emit('frames', { entryId, frames, calibrated: true })).ok);
  assert.ok((await stage.emit('stageEnded', { entryId })).ok);
  await settle();
  await settle();
  const res = stage.state.view!;
  assert.equal(res.phase, 'results');
  assert.ok(res.current!.scores[annPid].total >= 95, JSON.stringify(res.current!.scores));
  assert.equal(res.board[0].pid, annPid);
  const saved = await sql`select total from performances p join users u on u.id = p.user_id where u.username = 'test_ann' and p.song_key = 'hb:twinkle-twinkle'`;
  assert.equal(saved.length, 1, 'a signed-in singer\'s room score is kept');

  // Next song is Bob's, mic or not; the room votes it off. Bob cannot vote on his own song.
  assert.ok((await host.emit('control', { action: 'next' })).ok);
  await advance(5300);
  assert.equal(stage.state.view!.current!.entryId !== entryId, true);
  assert.equal((await b.emit('skipVote')).error, 'Singers can stop by asking the host.');
  await a2.emit('skipVote');
  await c.emit('skipVote');
  await settle();
  assert.equal(stage.state.view!.phase, 'results', 'two of three listeners voted to skip');

  // The host removes Cat, who is told and cannot rejoin with the same token.
  const cPid = c.state.view!.participants.find((p) => p.role === 'guest' && p.pid !== annPid && p.pid !== bobPid)!.pid;
  await host.emit('participant', { pid: cPid, action: 'kick' });
  await settle();
  assert.equal(c.state.kicked, true);
  assert.ok(!stage.state.view!.participants.some((p) => p.pid === cPid));
  // A removed guest's open socket cannot keep voting songs off.
  assert.ok((await host.emit('control', { action: 'next' })).ok);
  await advance(5300);
  assert.equal(stage.state.view!.phase, 'playing');
  assert.equal((await c.emit('skipVote')).error, 'You are not in this room.');
  await settle();
  assert.deepEqual(stage.state.view!.current!.skipVotes, []);
  await host.emit('control', { action: 'end' });
});

test('room modes: duet parts, battle, group, blind, team, permissions, stage handshake, auto-advance', async () => {
  const { withParts } = await import('../../../packages/core/src/modes.ts');
  const { room, hostToken } = createRoom({ name: 'Modes night', kind: 'party' }, clock);
  const host = connect(), a = connect(), b = connect(), stage = connect();
  const jh = await host.emit('join', { code: room.code, name: 'Host', avatar, token: hostToken });
  const ja = await a.emit('join', { code: room.code, name: 'Ann', avatar });
  const jb = await b.emit('join', { code: room.code, name: 'Bob', avatar });
  const [hostPid, annPid, bobPid] = [jh.pid, ja.pid, jb.pid] as string[];
  const v = () => stage.state.view!;
  /** Perfect frames for one part of a house song (0 = every line). */
  const perfect = (slug: string, part = 0, parts = false) => {
    const l = compile(houseSong(slug)!).lyrics;
    const fr: [number, number][] = [];
    for (const n of targets(parts ? withParts(l) : l, part)) for (let x = n.t; x < n.t + n.d; x += 0.05) fr.push([x, n.note]);
    return fr;
  };
  const play = async () => {
    assert.ok((await host.emit('control', { action: 'next' })).ok);
    await advance(5300);
    assert.equal(v().phase, 'playing');
    return v().current!.entryId;
  };

  // Guests cannot steer the room.
  for (const [ev, d] of [['control', { action: 'pause' }], ['settings', { scoring: false }], ['participant', { pid: annPid, action: 'kick' }], ['lyricAnchors', { anchors: [] }]] as const) {
    assert.equal((await a.emit(ev, d)).error, 'Only the host can do that.', ev);
  }
  // The stage screen joins but cannot queue or host.
  await stage.emit('join', { code: room.code, name: 'Stage', avatar, stage: true });
  assert.equal((await stage.emit('queueAdd', { songKey: 'hb:clementine', mode: 'solo' })).error, 'The stage screen cannot queue songs.');
  const stagePid = v().participants.find((p) => p.role === 'stage')!.pid;
  assert.equal((await host.emit('participant', { pid: stagePid, action: 'promote' })).error, 'The stage screen cannot host.');
  // Mode rules: a duet needs exactly two, garbage is refused before the room sees it.
  assert.match((await a.emit('queueAdd', { songKey: 'hb:clementine', mode: 'duet' })).error!, /needs 2 singers/);
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:nope', mode: 'karaoke' })).error);

  // Duet: both singers must be ready before the host can start; each is scored on their own lines only.
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:clementine', mode: 'duet', singers: [annPid, bobPid] })).ok);
  await a.emit('micStatus', { status: 'ready' });
  await b.emit('micStatus', { status: 'ready' });
  await host.emit('micStatus', { status: 'ready' }); // for the group song later
  let id = await play();
  assert.deepEqual(v().current!.singers, [annPid, bobPid]);
  await a.emit('frames', { entryId: id, frames: perfect('clementine', 1, true), calibrated: true });
  await b.emit('frames', { entryId: id, frames: perfect('clementine', 2, true), calibrated: true });
  assert.ok((await host.emit('frames', { entryId: id, frames: perfect('clementine'), calibrated: true })).ok, 'a non-singer is ignored, not an error');
  await stage.emit('stageEnded', { entryId: id });
  await settle();
  assert.equal(v().phase, 'results');
  assert.ok(v().current!.scores[annPid].total >= 90 && v().current!.scores[bobPid].total >= 90, JSON.stringify(v().current!.scores));
  assert.ok(!v().current!.scores[hostPid], 'the host did not sing');
  assert.match((v().current!.result as { headline: string }).headline, /^Together/);

  // Battle: the better singer wins.
  assert.ok((await b.emit('queueAdd', { songKey: 'hb:jingle-bells', mode: 'battle', singers: [bobPid, annPid] })).ok);
  id = await play();
  await a.emit('frames', { entryId: id, frames: perfect('jingle-bells'), calibrated: true });
  await b.emit('frames', { entryId: id, frames: perfect('jingle-bells').map(([t, m]) => [t, m + 3]), calibrated: true });
  await stage.emit('stageEnded', { entryId: id });
  await settle();
  assert.deepEqual((v().current!.result as { winners: string[] }).winners, [annPid], JSON.stringify(v().current!.scores));

  // Group: everyone connected sings, the stage does not.
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:twinkle-twinkle', mode: 'group' })).ok);
  await play();
  assert.deepEqual(new Set(v().current!.singers), new Set([hostPid, annPid, bobPid]));
  await host.emit('control', { action: 'skip' });
  await settle();
  assert.equal((v().current!.result as { headline: string }).headline, 'Skipped');

  // Audio output and host role are the host's to set, and every device sees them.
  for (const d of [{ audioOut: 'all' }, { hostRole: 'screen' }]) assert.equal((await a.emit('settings', d)).error, 'Only the host can do that.');
  assert.ok((await a.emit('settings', { audioOut: 'everywhere' })).error, 'unknown values are refused');
  await settle();
  assert.deepEqual([(v() as unknown as { settings: { audioOut: string; hostRole: string } }).settings.audioOut, (v() as unknown as { settings: { hostRole: string } }).settings.hostRole], ['stage', 'singer']);
  assert.ok((await host.emit('settings', { audioOut: 'all', hostRole: 'screen' })).ok);
  await settle();
  assert.equal((a.state.view as unknown as { settings: { audioOut: string } }).settings.audioOut, 'all', 'broadcast to the phones');
  // A screen-only host gets no part: not in a duet, not in the group, not in the start gate.
  await host.emit('micStatus', { status: 'pending' });
  assert.equal((await a.emit('queueAdd', { songKey: 'hb:silent-night', mode: 'duet', singers: [annPid, hostPid] })).error, 'The host is only running the screen tonight, so they cannot sing.');
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:jingle-bells', mode: 'group' })).ok);
  await settle();
  assert.deepEqual(new Set(v().next!.singers), new Set([annPid, bobPid]));
  assert.deepEqual(v().next!.waiting, [], 'the host has no mic to set up');
  await play();
  assert.deepEqual(new Set(v().current!.singers), new Set([annPid, bobPid]));
  await host.emit('control', { action: 'skip' });
  await host.emit('settings', { audioOut: 'stage', hostRole: 'singer' });
  await host.emit('micStatus', { status: 'ready' });

  // Blind: title and artist stay hidden in the queue and on stage until the results.
  assert.ok((await b.emit('queueAdd', { songKey: 'hb:silent-night', mode: 'blind' })).ok);
  await settle();
  assert.equal((a.state.view!.queue[0].song as { title?: string }).title, 'Mystery tape');
  id = await play();
  assert.equal((v().current!.song as { title?: string }).title, 'Mystery tape');
  await stage.emit('stageEnded', { entryId: id });
  await advance(7100); // nobody sends frames: the room stops waiting
  assert.equal(v().phase, 'results');
  assert.notEqual((v().current!.song as { title?: string }).title, 'Mystery tape', 'revealed at the results');

  // Team battle: scores add to the singer's team.
  await host.emit('participant', { pid: annPid, action: 'team', team: 'A' });
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:amazing-grace', mode: 'team' })).ok);
  id = await play();
  await a.emit('frames', { entryId: id, frames: perfect('amazing-grace'), calibrated: true });
  await stage.emit('stageEnded', { entryId: id });
  await settle();
  assert.ok((v() as unknown as { teams: { A: number; B: number } }).teams.A >= 90);

  // Auto-advance: results roll on to the next song after 15 s.
  await host.emit('settings', { autoAdvance: true });
  assert.ok((await b.emit('queueAdd', { songKey: 'hb:twinkle-twinkle', mode: 'solo' })).ok);
  assert.ok((await a.emit('queueAdd', { songKey: 'hb:clementine', mode: 'solo' })).ok);
  id = await play();
  await host.emit('control', { action: 'skip' });
  await advance(15_100);
  assert.equal(v().phase, 'announce', 'the next song started by itself');
  assert.notEqual(v().current!.entryId, id);
  await host.emit('control', { action: 'end' });

  // Host hands over; the old host loses control, the new one has it.
  assert.ok((await host.emit('participant', { pid: bobPid, action: 'promote' })).ok);
  assert.equal((await host.emit('control', { action: 'next' })).error, 'Only the host can do that.');
  await settle();
  assert.equal(v().hostPid, bobPid);
  // The host's phone dropping does not end the room; a reconnect with the token keeps the seat.
  b.s.disconnect();
  await settle();
  assert.equal(v().participants.find((p) => p.pid === bobPid)!.connected, false);
  const b2 = connect();
  assert.equal((await b2.emit('join', { code: room.code, name: 'Bob', avatar, token: jb.token })).pid, bobPid);
  assert.equal(room.hostPid, bobPid);
});

test('room: a guest file waits for the stage to buffer and uses its real length', async () => {
  const { room, hostToken } = createRoom({ name: 'Files', kind: 'party' }, clock);
  const host = connect(), stage = connect();
  const jh = await host.emit('join', { code: room.code, name: 'Host', avatar, token: hostToken });
  await stage.emit('join', { code: room.code, name: 'Stage', avatar, stage: true });
  const fileId = room.addFile(jh.pid as string, Buffer.from('fake'), 'audio/mpeg', 'mine.mp3');
  assert.ok((await host.emit('queueAdd', { songKey: `file:${fileId}`, mode: 'solo', lyricsText: '[00:01.00]hello\n[00:05.00]world' })).ok);
  await host.emit('micStatus', { status: 'ready' });
  await host.emit('control', { action: 'start' });
  await advance(5300);
  assert.equal(stage.state.view!.phase, 'announce', 'still buffering');
  const entryId = stage.state.view!.current!.entryId;
  await host.emit('stageReady', { entryId, duration: 93 });
  await settle();
  assert.equal(stage.state.view!.phase, 'announce', 'the host is not the audio device while a stage is on');
  await stage.emit('stageReady', { entryId, duration: 93 });
  await settle();
  assert.equal(stage.state.view!.phase, 'playing');
  assert.equal(stage.state.view!.current!.song.duration, 93);
  // A stage that never reports the end: the backstop finishes the song.
  await advance(93_000 + 1300 + 4100);
  assert.equal(stage.state.view!.phase, 'results');
});

test('room seeding: only a signed-in user brings a new song in, and it can be queued straight away', async () => {
  const DZ = '987650001';
  const stub: Record<string, unknown> = {
    [`https://api.deezer.com/track/${DZ}`]: { id: Number(DZ), title: 'Seeded Test Song', duration: 180, rank: 1, artist: { id: 5, name: 'Test Seeder' }, album: { id: 77 } },
    'https://api.deezer.com/album/77': { id: 77, title: 'Seeds', release_date: '2020-01-01', genres: { data: [{ name: 'Pop' }] } },
    'https://www.googleapis.com/': { items: [{ id: { videoId: 'seedVideo01' }, snippet: { title: 'Seeded Test Song (Karaoke Version)', channelTitle: 'Sing King' } }] },
    'https://www.youtube.com/oembed': { title: 'Seeded Test Song (Karaoke Version)', author_name: 'Sing King' },
  };
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith(base)) return real(url, init);
    const hit = Object.keys(stub).find((k) => u.startsWith(k));
    return hit ? new Response(JSON.stringify(stub[hit])) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  try {
    const guest = agent();
    await guest.init();
    assert.equal((await guest.call('POST', '/api/songs/import', { deezerId: DZ })).status, 401, 'a guest who is not signed in is refused');

    const u = agent();
    await u.init();
    await u.call('POST', '/api/auth/register', { username: 'test_seeder', password: 'seed-the-stage-7' });
    const imp = await u.call('POST', '/api/songs/import', { deezerId: DZ });
    assert.equal(imp.status, 201, JSON.stringify(imp.body));
    assert.equal(imp.body.found.video, 'attached');

    const { room } = createRoom({ name: 'Seed night', kind: 'party' }, clock);
    const s = connect(u.cookie());
    assert.ok((await s.emit('join', { code: room.code, name: 'Seeder', avatar })).ok);
    assert.ok((await s.emit('queueAdd', { songKey: `dz:${DZ}`, mode: 'solo' })).ok, 'the new song queues in the room');
    await settle();
    assert.equal(s.state.view!.queue[0].song.key, `dz:${DZ}`);
  } finally {
    globalThis.fetch = real;
    await sql`delete from song_sources where song_key = ${`dz:${DZ}`}`;
    await sql`delete from extra_songs where deezer_id = ${DZ}`;
  }
});

test('room video: the clock follows the stage video, and the host can swap the video', async () => {
  const { room, hostToken } = createRoom({ name: 'Video night', kind: 'party' }, clock);
  const host = connect(), guest = connect(), stage = connect();
  await host.emit('join', { code: room.code, name: 'Host', avatar, token: hostToken });
  await guest.emit('join', { code: room.code, name: 'Gus', avatar });
  await stage.emit('join', { code: room.code, name: 'Stage', avatar, stage: true });
  assert.ok((await host.emit('queueAdd', { songKey: 'dz:531950', mode: 'solo' })).ok);
  assert.ok((await host.emit('control', { action: 'start' })).ok, 'no mic set up: the song starts anyway');
  await advance(5300);
  const entryId = stage.state.view!.current!.entryId;
  await stage.emit('stageReady', { entryId, duration: 200 });
  await settle();
  assert.equal(stage.state.view!.phase, 'playing');
  await advance(20_000);
  // The video stalled to buffer: it is 3 s behind the room's clock, so the clock moves to it.
  await host.emit('stageClock', { entryId, pos: 15 }); // only the audio device counts
  await settle();
  assert.ok(Math.abs(positionAt(stage.state.view!.current!.timeline, now) - 15) > 2);
  await stage.emit('stageClock', { entryId, pos: 15 });
  await settle();
  assert.ok(Math.abs(positionAt(guest.state.view!.current!.timeline, now) - 15) < 0.01, 'every phone follows the video');
  // Swapping the video: only the host, only a video attached to the song, and it restarts from the top.
  assert.equal((await guest.emit('swapVideo', { videoId: 'qGAGzI_17o0' })).error, 'Only the host can do that.');
  assert.equal((await host.emit('swapVideo', { videoId: 'aaaaaaaaaaa' })).error, 'That video is not attached to this song.');
  assert.ok((await host.emit('swapVideo', { videoId: 'qGAGzI_17o0' })).ok);
  await settle();
  assert.equal(stage.state.view!.phase, 'announce');
  assert.equal((stage.state.view!.current!.song as unknown as { sources: { videoId: string }[] }).sources[0].videoId, 'qGAGzI_17o0');
  await host.emit('control', { action: 'end' });
});

test('lyric timing for a video is saved on the server for everyone, by signed-in singers only', async () => {
  const key = 'dz:531950', videoId = 'qGAGzI_17o0'; // a curated karaoke video
  const anon = agent();
  await anon.init();
  assert.equal((await anon.call('POST', `/api/songs/${key}/sync`, { videoId, anchors: [[12.76, 16.36]] })).status, 401);
  const u = agent();
  await u.init();
  await u.call('POST', '/api/auth/register', { username: 'test_timer', password: 'in-step-with-it-3' });
  assert.equal((await u.call('POST', `/api/songs/${key}/sync`, { videoId, anchors: [[1, 2, 3]] })).status, 400, 'a malformed point');
  assert.equal((await u.call('POST', `/api/songs/${key}/sync`, { videoId, anchors: Array.from({ length: 61 }, (_, i) => [i, i]) })).status, 400, 'too many points');
  assert.equal((await u.call('POST', `/api/songs/${key}/sync`, { videoId: 'aaaaaaaaaaa', anchors: [] })).status, 404, 'a video not attached to the song');
  try {
    assert.equal((await u.call('POST', `/api/songs/${key}/sync`, { videoId, anchors: [[12.76, 16.36], [142.82, 148.08]] })).status, 200);
    const seen = await agent().call('GET', `/api/songs/${key}`);
    assert.deepEqual(seen.body.song.sources[0].lyricAnchors, [[12.76, 16.36], [142.82, 148.08]], 'another visitor gets the timing');
  } finally {
    await u.call('POST', `/api/songs/${key}/sync`, { videoId, anchors: [] });
    await sql`delete from song_sources where song_key = ${key} and video_id = ${videoId} and lyric_anchors is null`;
  }
});

test('events: organiser creates, reopens as host, public page shows the board', async () => {
  const o = agent();
  await o.init();
  await o.call('POST', '/api/auth/register', { username: 'test_org', password: 'stage-lights-on-9' });
  const ev = await o.call('POST', '/api/events', { name: 'Friday Lounge', description: 'Office party', rules: { scoring: true, maxPerPerson: 2, guestsCanQueue: true, skipRatio: 0.6, autoAdvance: false } });
  assert.equal(ev.status, 201, JSON.stringify(ev.body));
  const pub = await agent().call('GET', `/api/events/${ev.body.id}`);
  assert.equal(pub.body.live, true);
  assert.equal(pub.body.code, ev.body.code);
  const reopen = await o.call('POST', `/api/events/${ev.body.id}/open`);
  assert.equal(reopen.body.code, ev.body.code);
  const h = connect(o.cookie());
  const j = await h.emit('join', { code: ev.body.code, name: 'Organiser', avatar, token: reopen.body.hostToken });
  assert.ok(j.ok);
  await settle();
  assert.equal(h.state.view!.participants.find((p) => p.pid === j.pid)!.role, 'host');
  const stranger = agent();
  await stranger.init();
  await stranger.call('POST', '/api/auth/register', { username: 'test_eve', password: 'not-the-owner-5' });
  assert.equal((await stranger.call('POST', `/api/events/${ev.body.id}/open`)).status, 403);
  assert.equal((await o.call('POST', `/api/events/${ev.body.id}/end`)).status, 200);
});

test('a guest file upload is refused before its body is read', async () => {
  const { room } = createRoom({ name: 'Upload night', kind: 'party' }, clock);
  const { request } = await import('node:http');
  const a = agent();
  const csrf = (await a.init()).body.csrfToken; // anyone can have a session and a CSRF token
  // Claims 30 MB (under the cap) and sends 1 KB: refusing must not wait for (or buffer) the rest.
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(`${base}/api/rooms/${room.code}/files`, { method: 'POST', headers: { 'content-type': 'audio/mpeg', 'content-length': 30_000_000, 'x-room-token': 'not-a-seat', cookie: a.cookie(), 'x-csrf-token': csrf } }, (r) => resolve(r.statusCode!));
    req.on('error', reject);
    req.write(Buffer.alloc(1024));
    setTimeout(() => reject(new Error('the server waited for the body')), 2000);
  });
  assert.equal(status, 403);
});

test('a party host who never comes back hands the room to a guest', async () => {
  const { room, hostToken } = createRoom({ name: 'Lost phone', kind: 'party' }, clock);
  const host = connect();
  const h = await host.emit('join', { code: room.code, name: 'Host', avatar, token: hostToken });
  const g = connect();
  const gj = await g.emit('join', { code: room.code, name: 'Guest', avatar });
  // Back within the grace period: still the host.
  host.s.disconnect();
  await settle();
  await advance(30_000);
  const back = connect();
  assert.equal((await back.emit('join', { code: room.code, name: 'Host', avatar, token: hostToken })).pid, h.pid);
  // The first drop's timer is gone: a second short drop does not cut the grace period.
  await advance(50_000);
  back.s.disconnect();
  await settle();
  await advance(20_000);
  assert.equal(room.hostPid, h.pid);
  // Gone for good: the guest takes over and can run the night.
  await advance(71_000);
  assert.equal(room.hostPid, gj.pid);
  assert.equal(g.state.view!.hostPid, gj.pid);
  assert.equal((await g.emit('settings', { autoAdvance: true })).ok, true);
  closeRoom(room.code);
});

test('guest files: all rooms together stay under one memory ceiling', async () => {
  const { FILES_CAP } = await import('../src/routes/rooms.ts');
  const { room } = createRoom({ name: 'Full night', kind: 'party' }, clock);
  const seat = await connect().emit('join', { code: room.code, name: 'Uploader', avatar });
  const a = agent();
  const csrf = (await a.init()).body.csrfToken;
  const upload = () => fetch(`${base}/api/rooms/${room.code}/files`, { method: 'POST', headers: { 'content-type': 'audio/mpeg', 'x-room-token': String(seat.token), cookie: a.cookie(), 'x-csrf-token': csrf }, body: Buffer.alloc(2000) });
  assert.equal((await upload()).status, 201);
  const other = createRoom({ name: 'Hoarder', kind: 'party' }, clock).room;
  other.files.set('big', { buf: { length: FILES_CAP } as Buffer, type: 'audio/mpeg', name: 'big', by: 'x', at: 0 });
  assert.equal((await upload()).status, 507);
  closeRoom(other.code);
  assert.equal((await upload()).status, 201);
  closeRoom(room.code);
});

test('sign-in limiter counts failures only', async () => {
  const express = (await import('express')).default;
  const { limiter } = await import('../src/middleware/http.ts');
  const app = express();
  app.post('/try/:ok', limiter(60_000, 2, 'Too many wrong passwords.', { limit: 2, skipSuccessfulRequests: true }), (req, res) => void res.status(req.params.ok === '1' ? 200 : 401).end());
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const url = (ok: number) => `http://127.0.0.1:${(srv.address() as AddressInfo).port}/try/${ok}`;
  const hit = async (ok: number) => (await fetch(url(ok), { method: 'POST' })).status;
  for (let i = 0; i < 5; i++) assert.equal(await hit(1), 200, 'a party signing in together is never blocked');
  assert.equal(await hit(0), 401);
  assert.equal(await hit(0), 401, 'at the limit');
  assert.equal(await hit(0), 429, 'over the limit');
  assert.equal(await hit(1), 429, 'the guesser waits out the window');
  srv.close();
});

test('room code guessing: wrong codes are throttled per address, right ones cost nothing', async () => {
  const { guessGuard, codeGuesses, GUESS_ERROR } = await import('../src/realtime.ts');
  let t = 0;
  const g = guessGuard(3, 1000, () => t);
  g.miss('a', 'AAAA'); g.miss('a', 'BBBB');
  for (let i = 0; i < 30; i++) g.miss('a', 'BBBB');
  assert.equal(g.blocked('a'), false, 'a crowd retrying one dead code counts once');
  g.miss('a', 'CCCC');
  assert.equal(g.blocked('a'), true, 'at the limit');
  g.miss('a', 'DDDD');
  assert.equal(g.blocked('a'), true, 'over the limit');
  assert.equal(g.blocked('b'), false, 'other addresses are not affected');
  t = 1000;
  assert.equal(g.blocked('a'), false, 'the window passes');
  g.sweep();

  // Wired into both doors: the HTTP lookup and the socket join, from this test's one address.
  const { room, hostToken } = createRoom({ name: 'Guess night', kind: 'party' }, clock);
  const a = agent();
  assert.equal((await a.call('GET', `/api/rooms/${room.code}`)).status, 200);
  const seated = await connect().emit('join', { code: room.code, name: 'Seated', avatar });
  assert.ok(seated.ok);
  for (let i = 0; i < 25 && !codeGuesses.blocked('127.0.0.1') && !codeGuesses.blocked('::ffff:127.0.0.1'); i++) {
    const miss = `ZZZ${String.fromCharCode(65 + i)}`;
    if (miss === room.code) continue;
    assert.equal((await a.call('GET', `/api/rooms/${miss}`)).status, 404);
  }
  const blocked = await a.call('GET', `/api/rooms/${room.code}`);
  assert.equal(blocked.status, 429, 'a blocked address is refused even with a right code');
  assert.equal(blocked.body.error, GUESS_ERROR);
  assert.equal((await connect().emit('join', { code: room.code, name: 'Guesser', avatar })).error, GUESS_ERROR);
  // Same NAT, real players: a seat or host token for that room still gets through.
  assert.equal((await fetch(`${base}/api/rooms/${room.code}`, { headers: { 'x-room-token': String(seated.token) } })).status, 200);
  assert.equal((await fetch(`${base}/api/rooms/${room.code}`, { headers: { 'x-room-token': 'made-up' } })).status, 429);
  assert.equal((await connect().emit('join', { code: room.code, name: 'Seated', avatar, token: seated.token })).pid, seated.pid);
  assert.ok((await connect().emit('join', { code: room.code, name: 'Host', avatar, token: hostToken })).ok);
  assert.equal((await connect().emit('join', { code: room.code, name: 'Guesser', avatar, token: 'made-up' })).error, GUESS_ERROR);
});
