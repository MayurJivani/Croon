// A guest's (and the host's) phone in a room: join, follow the song, queue, vote, cheer, sing.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { QRCodeSVG } from 'qrcode.react';
import { Play, Pause, SkipForward, Square, Rewind, FastForward, ThumbsUp, Trash2, ChevronUp, ChevronDown, Heart, Mic, MicOff, Tv, Share2, Shuffle, Dices, Upload, Crown, UserX, Search, QrCode, Type, Volume2, VolumeX, X, Plus, Timer, Film } from 'lucide-react';
import { audioContext } from '../audio/engines.ts';
import { KnockAnnounce } from '../components/Knock.tsx';
import { AVATAR_COLORS, AVATAR_GLYPHS } from '../../../../packages/core/src/labels.ts';
import type { Avatar as AvatarT, Participant, RoomView, SongMeta } from '../../../../packages/core/src/protocol.ts';
import { MODES, withParts, type ModeId } from '../../../../packages/core/src/modes.ts';
import { positionAt } from '../../../../packages/core/src/timeline.ts';
import { mapLyrics, addAnchor, nudgeAnchors, sungEnd, lineText, targets, type Anchor, type Lyrics as LyricsT, type Target } from '../../../../packages/core/src/lyrics.ts';
import { rateLine, lineVerdict, type Frame } from '../../../../packages/core/src/scoring.ts';
import { useRoom, roomToken, type Reply } from '../lib/room.ts';
import { useSongLyrics, usePrefs, DEFAULT_PREFS, useTranslation, canTranslate, type LyricPrefs } from '../lib/lyrics.ts';
import { useGetter } from '../lib/playback.ts';
import { useSession } from '../lib/session.tsx';
import { api } from '../lib/api.ts';
import type { Mic as MicT } from '../audio/mic.ts';
import { Lyrics } from '../components/Lyrics.tsx';
import { LyricSettings, STYLES } from '../components/LyricSettings.tsx';
import { Spotlight } from '../components/Spotlight.tsx';
import { ScoreReveal } from '../components/ScoreReveal.tsx';
import { Calibrate } from '../components/Calibrate.tsx';
import { RoomAudio } from '../components/RoomAudio.tsx';
import { Avatar, AVATAR_ICONS, ClubTape, Key, Loading, Toast, Field, genreInk, SourceTag } from '../components/ui.tsx';
import { TapeScrub } from '../components/TapeScrub.tsx';
import { roundOf } from '../../../../packages/core/src/queue.ts';
import { rememberRoom } from './Rooms.tsx';
import { FindAnySong } from '../components/FindAnySong.tsx';

const ME_KEY = 'croon:me';
const pickRandom = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)];

function JoinGate({ code, prefill, auto, onJoin }: { code: string; prefill: string; auto: boolean; onJoin(me: { name: string; avatar: AvatarT }): void }) {
  const { user } = useSession();
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(ME_KEY) ?? 'null') as { name: string; avatar: AvatarT } | null;
    } catch {
      return null;
    }
  }, []);
  const [name, setName] = useState(prefill || (saved?.name ?? user?.displayName ?? ''));
  const [avatar, setAvatar] = useState<AvatarT>(saved?.avatar ?? user?.avatar ?? { glyph: pickRandom(AVATAR_GLYPHS), color: pickRandom(AVATAR_COLORS) });
  // The session loads after first paint (e.g. back from Futile Club), so fill an empty name then.
  useEffect(() => {
    if (user) setName((n) => n || user.displayName);
  }, [user]);
  const [info, setInfo] = useState<{ name: string; people: number; kind: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<{ name: string; people: number; kind: string }>(`/rooms/${code}`, { headers: { 'x-room-token': roomToken(code, false) ?? '' } }).then(setInfo).catch((e) => setErr(e.message));
  }, [code]);
  const join = () => {
    const me = { name: name.trim().slice(0, 24), avatar };
    try {
      localStorage.setItem(ME_KEY, JSON.stringify(me));
    } catch {
      /* ignore */
    }
    onJoin(me);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    join();
  };
  useEffect(() => {
    if (auto && prefill) join();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="join-gate"><h1>Room {code}</h1><Toast msg={err} tone="error" /><Link to="/rooms" className="key key-md"><span>Try another code</span></Link></div>;
  return (
    <form className="join-gate" onSubmit={submit}>
      <div>
        <p className="room-code">{code}</p>
        <h1 style={{ fontSize: 'clamp(2.4rem, 9vw, 3.6rem)' }}>{info?.name ?? 'Joining…'}</h1>
        {info && <p className="empty">{info.people} {info.people === 1 ? 'person' : 'people'} here{info.kind === 'event' ? ' · organised event' : ''}</p>}
      </div>
      <Field label="Your name">
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={24} required autoFocus placeholder="What should the stage call you?" />
      </Field>
      <div className="field">
        <span className="field-label">Your badge</span>
        <div className="glyphs" role="group" aria-label="Badge icon">
          {AVATAR_GLYPHS.map((g) => {
            const I = AVATAR_ICONS[g];
            return <button type="button" key={g} aria-pressed={avatar.glyph === g} aria-label={g} onClick={() => setAvatar({ ...avatar, glyph: g })} style={avatar.glyph === g ? { background: avatar.color, color: 'var(--card-ink)' } : undefined}><I size={20} /></button>;
          })}
        </div>
        <div className="swatches" role="group" aria-label="Badge colour">
          {AVATAR_COLORS.map((c) => <button type="button" key={c} aria-pressed={avatar.color === c} aria-label={`Colour ${c}`} style={{ background: c }} onClick={() => setAvatar({ ...avatar, color: c })} />)}
        </div>
      </div>
      <Key tone="hot" size="lg" type="submit" disabled={!name.trim()}>Join the room</Key>
      <ClubTape verb="Join" />
      {!user && <p className="field-hint">Joining needs no account. <Link to="/signin">Sign in</Link> first if you want tonight's scores saved to your profile.</p>}
    </form>
  );
}

/** The singer's microphone: live pitch to the stage, frames to the server when the song ends. */
function useSingerMic(view: RoomView | null, pid: string | null, serverNow: () => number, live: (t: number, m: number | null) => void, emit: (e: string, d?: unknown) => Promise<Reply>) {
  const mic = useRef<MicT | null>(null);
  const frames = useRef<Frame[]>([]);
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  const sentFor = useRef<string | null>(null);
  const c = view?.current;
  const singing = !!c && !!pid && c.singers.includes(pid);
  const entry = c?.entryId;

  useEffect(() => {
    frames.current = [];
  }, [entry]);
  useEffect(() => {
    if (!on || !mic.current || !singing || view?.phase !== 'playing' || !c) return;
    let n = 0;
    const m0 = mic.current;
    m0.start(() => positionAt(c.timeline, serverNow()), (t, m, l) => {
      if (t < 0 || !c.timeline.playing) return;
      frames.current.push([Math.round(t * 1000) / 1000, m]);
      setLevel(l);
      if (n++ % 2 === 0) live(t, m); // about 12 a second to the stage's pitch lane
    });
    return () => m0.stop();
  }, [on, singing, view?.phase, c?.timeline, serverNow, live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (view?.phase === 'results' && singing && entry && sentFor.current !== entry && view.settings.scoring) {
      sentFor.current = entry;
      void emit('frames', { entryId: entry, frames: frames.current.slice(0, 19_000), calibrated: on });
    }
  }, [view?.phase, singing, entry, emit, on, view?.settings.scoring]);
  useEffect(() => {
    const m = mic;
    return () => m.current?.close();
  }, []);
  return { mic, on, setOn, level, singing, frames };
}

/** Rates each line the moment it ends, from this phone's own frames: Perfect, Great, Good or Miss. */
function useLineRating(lyrics: LyricsT | null, frames: React.RefObject<Frame[]>, getPos: () => number, active: boolean, ts: Target[]) {
  const [verdict, setVerdict] = useState<{ v: string; n: number } | null>(null);
  const done = useRef(-1);
  useEffect(() => {
    done.current = -1;
    setVerdict(null);
  }, [lyrics]);
  useEffect(() => {
    if (!active || !lyrics) return;
    const t = setInterval(() => {
      const pos = getPos();
      const i = lyrics.lines.findLastIndex((l) => sungEnd(l, lyrics.wordTimed) + 0.3 < pos);
      if (i <= done.current) return;
      done.current = i;
      if (pos - sungEnd(lyrics.lines[i], lyrics.wordTimed) > 3) return; // a seek past it, not a line just sung
      setVerdict({ v: lineVerdict(rateLine(frames.current, lyrics.lines[i], lyrics.wordTimed, ts)), n: i });
    }, 250);
    return () => clearInterval(t);
  }, [active, lyrics, frames, getPos, ts]);
  return verdict;
}

/** Host lyric sync, in plain words: nudge the whole song, or tap when a line really starts. */
function SyncPanel({ c, lyrics, raw, getPos, emit, onClose }: { c: NonNullable<RoomView['current']>; lyrics: LyricsT; raw: LyricsT; getPos: () => number; emit: (e: string, d?: unknown) => Promise<Reply>; onClose(): void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 300);
    return () => clearInterval(t);
  }, []);
  const pos = getPos();
  // The next line due (or the one just starting): the one the host is about to hear.
  const i = Math.max(0, lyrics.lines.findIndex((l) => l.t > pos - 1.5));
  const line = lyrics.lines[i];
  const set = (anchors: Anchor[]) => void emit('lyricAnchors', { anchors });
  return (
    <div className="panel sync-panel">
      <div className="row" style={{ justifyContent: 'space-between' }}><b>Fix lyric timing</b><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
      {line && (
        <>
          <p className="field-hint">Tap the button the moment the singer starts this line:</p>
          <Key tone="hot" size="lg" onClick={() => set(addAnchor(c.lyricAnchors, raw.lines[i].t, getPos()))}>“{lineText(line)}” now</Key>
        </>
      )}
      <p className="field-hint">Or move all the lyrics:</p>
      <div className="row">
        <Key onClick={() => set(nudgeAnchors(c.lyricAnchors, 0.5))}>Lyrics too early</Key>
        <Key onClick={() => set(nudgeAnchors(c.lyricAnchors, -0.5))}>Lyrics too late</Key>
      </div>
      {c.lyricAnchors.length > 0 && <button className="link-btn" onClick={() => set([])}>Reset timing</button>}
      <p className="field-hint">Saved for everyone who plays this video.</p>
    </div>
  );
}

type Yt = Extract<SongMeta['sources'][number], { kind: 'youtube' }>;

/** Host swaps the video playing on the TV: another attached one, or a pasted YouTube link. */
function VideoPanel({ c, emit, onClose }: { c: NonNullable<RoomView['current']>; emit: (e: string, d?: unknown) => Promise<Reply>; onClose(): void }) {
  const { user } = useSession();
  const [list, setList] = useState<Yt[]>([]);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const key = c.song.key;
  useEffect(() => {
    api<{ song: SongMeta }>(`/songs/${encodeURIComponent(key)}`).then((r) => setList(r.song.sources.filter((s): s is Yt => s.kind === 'youtube'))).catch(() => {});
  }, [key]);
  const play = async (videoId: string) => {
    const r = await emit('swapVideo', { videoId });
    if (r.error) setMsg(r.error);
    else onClose();
  };
  const paste = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ source: Yt }>(`/songs/${encodeURIComponent(key)}/sources`, { method: 'POST', body: { url } });
      await play(r.source.videoId);
    } catch (x) {
      setMsg((x as Error).message);
    }
  };
  const current = c.song.sources[0]?.kind === 'youtube' ? c.song.sources[0].videoId : null;
  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between' }}><b>Change video</b><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
      <Toast msg={msg} tone="error" />
      <ul className="people">
        {list.map((v) => (
          <li key={v.videoId}>
            <div className="who">{v.videoTitle}<small>{v.channel}{v.label ? ` · ${v.label}` : ''}</small></div>
            {v.videoId === current ? <span className="field-hint">Playing</span> : <Key size="sm" onClick={() => play(v.videoId)}>Play this</Key>}
          </li>
        ))}
      </ul>
      {user && key.startsWith('dz:') ? (
        <form className="row" onSubmit={paste}>
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a YouTube link" aria-label="YouTube link" style={{ flex: 1 }} required />
          <Key type="submit" size="sm">Use</Key>
        </form>
      ) : <p className="field-hint">{key.startsWith('dz:') ? 'Sign in to paste your own YouTube link.' : 'This song has no other videos.'}</p>}
    </div>
  );
}

/** The next song in one line, and a mic check button if it is yours. Nobody waits for a mic: without one you sing unscored. */
function NextUp({ view, pid, calibrate }: { view: RoomView; pid: string; calibrate(): void }) {
  const n = view.next, q = view.queue[0];
  if (!n || !q) return null;
  const who = (p: string) => view.participants.find((x) => x.pid === p)?.name ?? 'Someone';
  const mine = n.singers.includes(pid);
  const me = view.participants.find((x) => x.pid === pid);
  return (
    <div className="next-up">
      <p><span className="field-label">Next</span> <b>{q.song.title}</b> · {n.singers.map((s) => (s === pid ? 'you' : who(s))).join(' & ')}{q.mode !== 'solo' ? ` · ${MODES[q.mode].name}` : ''}</p>
      {mine && n.needsMic && me?.mic !== 'ready' && <Key size="sm" tone="hot" onClick={calibrate} icon={<Mic size={14} />}>Mic check to get scored</Key>}
      {mine && n.needsMic && me?.mic === 'ready' && <span className="field-hint"><Mic size={12} aria-hidden /> Your mic is ready</span>}
    </div>
  );
}

function QueueTab({ view, pid, emit }: { view: RoomView; pid: string; emit: (e: string, d?: unknown) => Promise<Reply> }) {
  const host = view.hostPid === pid;
  const name = (p: string) => view.participants.find((x) => x.pid === p)?.name ?? 'Someone';
  const [err, setErr] = useState<string | null>(null);
  const act = async (ev: string, d: unknown) => {
    const r = await emit(ev, d);
    setErr(r.error ?? null);
  };
  if (!view.queue.length) return <p className="empty">Nothing queued yet. Tap Add a song.</p>;
  // Side A is this round of the mixtape (one song each); Side B is everything after it.
  const rounds = view.queue.map((q, i) => roundOf(view.queue.map((x) => ({ ...x, songKey: x.song.key, at: 0 })), i));
  const firstB = rounds.findIndex((r) => r > 0);
  return (
    <>
      <Toast msg={err} tone="error" />
      <p className="side-label"><span className="side-mark">A</span> This round</p>
      <ul className="queue">
        <AnimatePresence initial={false}>
          {view.queue.map((q, i) => [i === firstB && <motion.li key="side-b" layout className="side-label"><span className="side-mark">B</span> Next round</motion.li>, (
            <motion.li key={q.id} layout initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 40 }} transition={{ type: 'spring', stiffness: 420, damping: 34 }} className="qitem">
              <i className="band" style={{ background: genreInk(q.song.genre) }} />
              <span className="qn">{i + 1}</span>
              <div className="qt">
                <b>{q.song.title}</b>
                <span>{q.singers.map(name).join(' & ')}{q.mode !== 'solo' ? ` · ${MODES[q.mode].name}` : ''}</span>
              </div>
              <span className="votes num" aria-label={`${q.votes.length} votes`}>{q.votes.length || ''}</span>
              <button className="icon-btn" aria-pressed={q.votes.includes(pid)} onClick={() => act('queueVote', { id: q.id })} aria-label={`Vote for ${q.song.title}`}><ThumbsUp size={16} /></button>
              {host && <button className="icon-btn" onClick={() => act('queueMove', { id: q.id, to: Math.max(0, i - 1) })} disabled={i === 0} aria-label="Move up"><ChevronUp size={16} /></button>}
              {host && <button className="icon-btn" onClick={() => act('queueMove', { id: q.id, to: i + 1 })} disabled={i === view.queue.length - 1} aria-label="Move down"><ChevronDown size={16} /></button>}
              {(host || q.addedBy === pid) && <button className="icon-btn" onClick={() => act('queueRemove', { id: q.id })} aria-label={`Remove ${q.song.title}`}><Trash2 size={16} /></button>}
            </motion.li>
          )])}
        </AnimatePresence>
      </ul>
      <p className="field-hint" style={{ marginTop: 10 }}>The queue rotates: one song per person per round. Votes lift a song within its round. Up to {view.settings.maxPerPerson} songs each.</p>
    </>
  );
}

function AddTab({ view, pid, emit, preset }: { view: RoomView; pid: string; emit: (e: string, d?: unknown) => Promise<Reply>; preset: string | null }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SongMeta[]>([]);
  const [song, setSong] = useState<SongMeta | null>(null);
  const [mode, setMode] = useState<ModeId>('solo');
  const [partner, setPartner] = useState('');
  const [msg, setMsg] = useState<{ t: string; tone: 'info' | 'error' } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [lyricsText, setLyricsText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [searched, setSearched] = useState('');
  const { user } = useSession();
  const others = view.participants.filter((p) => p.pid !== pid && p.role !== 'stage' && !(p.role === 'host' && view.settings.hostRole === 'screen'));

  useEffect(() => {
    if (preset) api<{ song: SongMeta }>(`/songs/${encodeURIComponent(preset)}`).then((r) => setSong(r.song)).catch(() => {});
  }, [preset]);
  useEffect(() => {
    const t = setTimeout(() => {
      api<{ songs: SongMeta[] }>(`/songs/search?${new URLSearchParams({ q, playable: '1', limit: '20' })}`).then((r) => { setResults(r.songs); setSearched(q.trim()); }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const needsPartner = mode === 'duet' || mode === 'battle';
  const add = async (songKey: string, extra: object = {}) => {
    setBusy(true);
    const singers = needsPartner ? [pid, partner] : mode === 'team' && partner ? [pid, partner] : [pid];
    const r = await emit('queueAdd', { songKey, mode, singers, ...extra });
    setBusy(false);
    if (r.error) return setMsg({ t: r.error, tone: 'error' });
    setMsg({ t: mode === 'challenge' ? 'The dice picked your song. Check the queue.' : `Queued. You're number ${view.queue.length + 1}.`, tone: 'info' });
    setSong(null);
    setQ('');
  };
  // A song brought into Croon from here goes straight into the queue, unless a partner still has to be picked.
  const seeded = (s: SongMeta) => {
    if (needsPartner && !partner) {
      setSong(s);
      return setMsg({ t: 'Added to Croon. Pick who sings with you, then add it to the queue.', tone: 'info' });
    }
    void add(s.key);
  };
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/rooms/${view.code}/files`, { method: 'POST', headers: { 'content-type': file.type || 'audio/mpeg', 'x-room-token': roomToken(view.code, false) ?? '', 'x-file-name': encodeURIComponent(file.name), 'x-csrf-token': (await api<{ csrfToken: string }>('/csrf-token')).csrfToken }, body: file });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      await add(j.songKey, lyricsText ? { lyricsText } : {});
      setFile(null);
    } catch (e) {
      setMsg({ t: (e as Error).message, tone: 'error' });
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <details>
        <summary className="field-label" style={{ cursor: 'pointer' }}>Singing: {MODES[mode].name} · change</summary>
        <div className="mode-pick" role="group" aria-label="Game mode" style={{ marginTop: 8 }}>
          {(Object.keys(MODES) as ModeId[]).filter((m) => m !== 'roulette').map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}><b>{MODES[m].name}</b><span>{MODES[m].blurb}</span></button>
          ))}
        </div>
      </details>
      {(needsPartner || mode === 'team') && (
        <Field label={needsPartner ? 'Sing with' : 'Partner (optional)'}>
          <select value={partner} onChange={(e) => setPartner(e.target.value)}>
            <option value="">{needsPartner ? 'Pick someone…' : 'Just me'}</option>
            {others.map((p) => <option key={p.pid} value={p.pid}>{p.name}</option>)}
          </select>
        </Field>
      )}
      <Toast msg={msg?.t ?? null} tone={msg?.tone} />
      {mode === 'challenge' ? (
        <Key tone="hot" onClick={() => add('random')} disabled={busy} icon={<Shuffle size={16} />}>Roll a random song</Key>
      ) : song ? (
        <div className="now-card">
          <div className="now-head"><div className="t"><b>{mode === 'blind' ? 'Mystery tape' : song.title}</b><span>{song.artist}</span></div></div>
          <div className="host-deck">
            <Key tone="hot" onClick={() => add(song.key)} disabled={busy || (needsPartner && !partner)}>Add to queue</Key>
            <Key tone="ghost" onClick={() => setSong(null)}>Change song</Key>
          </div>
        </div>
      ) : (
        <>
          <label className="search-bar" style={{ padding: 6 }}>
            <span className="q"><Search size={18} aria-hidden /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a song to sing" aria-label="Find a song" /></span>
          </label>
          <ul className="shelf">
            {results.map((s) => (
              <li key={s.key}>
                {/* One tap queues it; only a duet or battle without a partner stops to ask. */}
                <button className="spine" disabled={busy} onClick={() => (needsPartner && !partner ? setSong(s) : void add(s.key))}>
                  <i className="spine-band" style={{ background: genreInk(s.genre) }} />
                  <b className="spine-title">{s.title}</b>
                  <span className="spine-artist">{s.artist}</span>
                  <span className="spine-meta"><SourceTag song={s} /></span>
                </button>
              </li>
            ))}
          </ul>
          {!user ? (
            searched.length >= 2 && !results.length && <p className="field-hint">Not in Croon yet. <Link to="/signin" state={{ from: `/r/${view.code}` }}>Sign in</Link> to add new songs from here.</p>
          ) : searched.length >= 2 && !results.length ? (
            <FindAnySong key={searched} initial={searched} auto onPick={seeded} />
          ) : (
            <details>
              <summary className="field-label" style={{ cursor: 'pointer' }}>Not here? Find any song</summary>
              <FindAnySong initial={searched} onPick={seeded} />
            </details>
          )}
        </>
      )}
      <details>
        <summary className="field-label" style={{ cursor: 'pointer' }}>Bring your own file</summary>
        <div className="form" style={{ marginTop: 12 }}>
          <p className="field-hint">Uploads to this room only, for the stage to play tonight. It is deleted when the room closes. Only use tracks you have the right to play.</p>
          <input type="file" accept="audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Audio file" />
          <input type="file" accept=".lrc,.txt,text/plain" onChange={async (e) => { const f = e.target.files?.[0]; setLyricsText(f ? await f.text() : null); }} aria-label="Lyrics file (LRC or UltraStar)" />
          <Key onClick={upload} disabled={!file || busy} icon={<Upload size={16} />}>Upload and queue</Key>
        </div>
      </details>
    </div>
  );
}

function PeopleTab({ view, pid, emit }: { view: RoomView; pid: string; emit: (e: string, d?: unknown) => Promise<Reply> }) {
  const host = view.hostPid === pid;
  const [err, setErr] = useState<string | null>(null);
  const act = async (d: object) => setErr((await emit('participant', d)).error ?? null);
  return (
    <>
      <Toast msg={err} tone="error" />
      <ul className="people">
        {view.participants.map((p) => (
          <li key={p.pid} className={p.connected ? '' : 'off'}>
            <Avatar a={p.avatar} size={34} />
            <div className="who">
              {p.name}{p.pid === pid ? ' (you)' : ''}
              <small>{p.role === 'host' ? 'Host' : p.role === 'stage' ? 'Stage screen' : p.username ? `@${p.username}` : 'Guest'}{p.team ? ` · Team ${p.team}` : ''}{p.connected ? '' : ' · away'}</small>
            </div>
            {host && p.role !== 'stage' && (
              <>
                <select value={p.team ?? ''} onChange={(e) => act({ pid: p.pid, action: 'team', team: e.target.value || null })} aria-label={`Team for ${p.name}`} style={{ height: 36 }}>
                  <option value="">No team</option><option value="A">Team A</option><option value="B">Team B</option>
                </select>
                {p.pid !== pid && <button className="icon-btn" onClick={() => act({ pid: p.pid, action: 'promote' })} aria-label={`Make ${p.name} host`} title="Make host"><Crown size={16} /></button>}
                {p.pid !== pid && <button className="icon-btn" onClick={() => confirm(`Remove ${p.name} from the room?`) && act({ pid: p.pid, action: 'kick' })} aria-label={`Remove ${p.name}`} title="Remove"><UserX size={16} /></button>}
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function BoardTab({ view }: { view: RoomView }) {
  const teams = view.teams.A || view.teams.B;
  return (
    <>
      {teams > 0 && <div className="teams" style={{ marginBottom: 14 }}><div><span>Team A</span><b>{view.teams.A}</b></div><div><span>Team B</span><b>{view.teams.B}</b></div></div>}
      {view.board.length ? (
        <ol className="board">{view.board.map((b) => <li key={b.pid}><Avatar a={b.avatar} size={28} /><span>{b.name}</span><small>{b.count} {b.count === 1 ? 'song' : 'songs'}</small><b>{b.best}</b></li>)}</ol>
      ) : <p className="empty">No scores yet tonight.</p>}
    </>
  );
}

function SettingsTab({ view, emit }: { view: RoomView; emit: (e: string, d?: unknown) => Promise<Reply> }) {
  const s = view.settings;
  const set = (p: object) => void emit('settings', p);
  const seg = <K extends 'audioOut' | 'hostRole' | 'stageLyrics'>(k: K, label: string, opts: [RoomView['settings'][K], string][]) => (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="seg" role="group" aria-label={label}>
        {opts.map(([v, t]) => <button key={v} aria-pressed={s[k] === v} onClick={() => set({ [k]: v })}>{t}</button>)}
      </div>
    </div>
  );
  return (
    <div className="form" style={{ maxWidth: 'none' }}>
      {seg('stageLyrics', 'Lyrics under videos on the TV', [['auto', 'Auto'], ['on', 'Show'], ['off', 'Video only']])}
      <p className="field-hint" style={{ marginTop: -10 }}>Auto hides them when the video already has its own words.</p>
      {seg('audioOut', 'Music plays on', [['stage', 'TV only'], ['all', 'Every phone']])}
      {seg('hostRole', 'You (the host)', [['singer', 'Sing too'], ['screen', 'Just run it']])}
      <label className="check"><input type="checkbox" checked={s.scoring} onChange={(e) => set({ scoring: e.target.checked })} /> Scoring on</label>
      <label className="check"><input type="checkbox" checked={s.autoAdvance} onChange={(e) => set({ autoAdvance: e.target.checked })} /> Start the next song by itself</label>
      <label className="check"><input type="checkbox" checked={s.guestsCanQueue} onChange={(e) => set({ guestsCanQueue: e.target.checked })} /> Guests can add songs</label>
      <label className="range-row"><span>Lyric style</span>
        <select value={s.stageLyricStyle} onChange={(e) => set({ stageLyricStyle: e.target.value as RoomView['settings']['stageLyricStyle'] })} aria-label="Stage lyric style">
          {[['auto', 'Pick by song'], ...STYLES].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label className="range-row"><span>Songs each</span><input type="range" min={1} max={10} value={s.maxPerPerson} onChange={(e) => set({ maxPerPerson: Number(e.target.value) })} /><b className="num">{s.maxPerPerson}</b></label>
      <label className="range-row"><span>Skip needs</span><input type="range" min={0.3} max={1} step={0.05} value={s.skipRatio} onChange={(e) => set({ skipRatio: Number(e.target.value) })} /><b className="num">{Math.round(s.skipRatio * 100)}%</b></label>
    </div>
  );
}

export default function Room() {
  const { code: raw = '' } = useParams();
  const code = raw.toUpperCase();
  const [sp] = useSearchParams();
  const [me, setMe] = useState<{ name: string; avatar: AvatarT } | null>(null);
  const { view, pid, error, status, emit, live, serverNow } = useRoom(code, me);
  const [prefill] = useState(() => (sp.get('name') ?? '').trim().slice(0, 24));
  const auto = useRef(!!prefill);
  useEffect(() => {
    // A link's auto-join is tried once; if the server refuses it, show the form instead.
    if (auto.current && me && error && !view) {
      auto.current = false;
      setMe(null);
    }
  }, [me, error, view]);
  const [tab, setTab] = useState<'queue' | 'add' | 'people' | 'board' | 'settings'>(sp.get('add') ? 'add' : 'queue');
  const [prefs, setPrefs] = usePrefs<LyricPrefs>('croon:phone-lyrics', DEFAULT_PREFS);
  const [calib, setCalib] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [toast, setToast] = useState<{ t: string; tone: 'info' | 'error' } | null>(null);
  const [showLyricOpts, setShowLyricOpts] = useState(false);
  const [panel, setPanel] = useState<'sync' | 'video' | null>(null);
  const [audioJoined, setAudioJoined] = useState(false);
  const [phoneMute, setPhoneMute] = useState<boolean | null>(null);
  const singer = useSingerMic(view, pid, serverNow, live, emit);
  // The room shows what this phone's mic really is: reloads, closed setups and reconnects all resync here.
  const myMic = view?.participants.find((p) => p.pid === pid)?.mic;
  const wantMic = calib ? 'calibrating' : singer.on ? 'ready' : 'pending';
  useEffect(() => {
    if (myMic && myMic !== wantMic && status === 'live') void emit('micStatus', { status: wantMic });
  }, [myMic, wantMic, status, emit]);

  useEffect(() => void rememberRoom(code), [code]);
  const c = view?.current ?? null;
  const lyr = useSongLyrics(c?.song ?? null, c?.lyricsText ?? null);
  const tr = useTranslation(c?.song ?? null, lyr.lyrics, prefs.translation && canTranslate(c?.song ?? null, lyr.lyrics));
  const lyrics = useMemo(() => {
    if (!tr.lyrics || !c) return null;
    const l = MODES[c.mode].parts ? withParts(tr.lyrics) : tr.lyrics;
    return mapLyrics(l, c.lyricAnchors);
  }, [tr.lyrics, c?.lyricAnchors, c?.mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const getPos = useGetter(() => (c ? positionAt(c.timeline, serverNow()) : 0));
  const [pos, setPos] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setPos(getPos()), 500);
    return () => clearInterval(t);
  }, [getPos]);
  const doEmit = useCallback(async (ev: string, d?: unknown) => {
    const r = await emit(ev, d);
    if (r.error) setToast({ t: r.error, tone: 'error' });
    return r;
  }, [emit]);
  const myPartNo = c && pid && MODES[c.mode].parts ? c.singers.indexOf(pid) + 1 : 0;
  const myTargets = useMemo(() => (lyrics?.pitched ? targets(lyrics, myPartNo) : []), [lyrics, myPartNo]);
  const verdict = useLineRating(lyrics, singer.frames, getPos, singer.on && singer.singing && view?.phase === 'playing', myTargets);
  useEffect(() => setPanel(null), [c?.entryId]);
  // The server hands a party room on when the host's phone is gone; tell the new host.
  const lastHost = useRef(view?.hostPid);
  useEffect(() => {
    const gone = view?.participants.find((p) => p.pid === lastHost.current)?.connected === false;
    if (lastHost.current && view?.hostPid === pid && lastHost.current !== pid && gone) setToast({ t: 'The host left, so you run the room now.', tone: 'info' });
    lastHost.current = view?.hostPid;
  }, [view?.hostPid, view?.participants, pid]);

  if (!me) return <JoinGate code={code} prefill={prefill} auto={auto.current} onJoin={setMe} />;
  if (status === 'kicked') return <div className="join-gate"><h1>You were removed</h1><p className="empty">The host removed you from room {code}.</p><Link to="/" className="key key-md"><span>Back to the lounge</span></Link></div>;
  if (status === 'closed') return <div className="join-gate"><h1>The room has closed</h1><p className="empty">Thanks for singing.</p><Link to="/rooms" className="key key-md"><span>Start or join another</span></Link></div>;
  if (error && !view) return <div className="join-gate"><Toast msg={error} tone="error" /><Link to="/rooms" className="key key-md"><span>Back to rooms</span></Link></div>;
  if (!view || !pid) return <Loading label="Joining the room" />;

  const host = view.hostPid === pid;
  const stageOn = view.participants.some((p) => p.role === 'stage' && p.connected);
  const iPlayAudio = host && !stageOn;
  const playAlong = view.settings.audioOut === 'all' && !iPlayAudio && !!c && (view.phase === 'announce' || view.phase === 'playing');
  // shortcut: YouTube stays stage-only: the embed cannot nudge its speed, and phones block its sound without a tap inside the video; revisit with an audio-only source.
  const phoneCanPlay = c?.song.sources[0]?.kind !== 'youtube';
  // A singer's own phone starts muted so the track does not leak into their mic.
  const muted = phoneMute ?? singer.singing;
  const singers = c ? (c.singers.map((s) => view.participants.find((p) => p.pid === s)).filter(Boolean) as Participant[]) : [];
  const myPart = c && MODES[c.mode].parts ? c.singers.indexOf(pid) + 1 || undefined : undefined;
  const joinUrl = `${location.origin}/r/${code}`;
  const share = async () => {
    if (navigator.share) await navigator.share({ title: `Join ${view.name} on Croon`, url: joinUrl }).catch(() => {});
    else {
      // No clipboard on plain http (a LAN address): show the link instead of failing silently.
      const ok = await navigator.clipboard?.writeText(joinUrl).then(() => true, () => false);
      setToast({ t: ok ? 'Invite link copied.' : `Invite link: ${joinUrl}`, tone: 'info' });
    }
  };

  return (
    <div className="room">
      <div className="room-bar">
        <span className={`status-dot${status === 'live' ? '' : ' off'}`} aria-label={status === 'live' ? 'Connected' : 'Reconnecting'} />
        <span className="room-code">{code}</span>
        <span className="room-name">{view.name}</span>
        <span className="fill" style={{ flex: 1 }} />
        <button className="icon-btn" onClick={share} aria-label="Share invite link"><Share2 size={18} /></button>
        <button className="icon-btn" onClick={() => setShowQr((v) => !v)} aria-pressed={showQr} aria-label="Show join QR code"><QrCode size={18} /></button>
        <Link to={`/stage/${code}`} className="icon-btn" aria-label="Open the stage screen" title="Open on the TV"><Tv size={18} /></Link>
      </div>
      {status !== 'live' && <p className="toast">Reconnecting… you keep your place in the queue.</p>}
      <Toast msg={toast?.t ?? null} tone={toast?.tone} />
      {showQr && <div style={{ background: 'var(--card)', padding: 16, borderRadius: 12, alignSelf: 'center', lineHeight: 0 }}><QRCodeSVG value={joinUrl} size={200} bgColor="#f2e8dc" fgColor="#1c1716" /></div>}
      {showQr && host && <KnockAnnounce code={code} />}
      {host && !stageOn && view.phase === 'lobby' && <p className="notice"><b>No stage screen yet.</b> Open <Link to={`/stage/${code}`}>/stage/{code}</Link> on the TV or a laptop. Until then this device plays the music.</p>}

      <section className="now-card" aria-label="Now playing">
        {calib && <div style={{ padding: 12 }}><Calibrate onClose={() => setCalib(false)} onReady={(m) => { singer.mic.current = m; singer.setOn(true); setCalib(false); }} /></div>}
        {!c && (
          <div className="results-card">
            <p className="headline">{!view.queue.length ? 'Add a song to get going' : host ? 'Ready when you are' : 'The host will start soon'}</p>
            <NextUp view={view} pid={pid} calibrate={() => setCalib(true)} />
            {!view.queue.length && <Key tone="hot" size="lg" onClick={() => setTab('add')} icon={<Plus size={18} />}>Add a song</Key>}
            {host && view.queue.length > 0 && <Key tone="hot" size="lg" onClick={() => doEmit('control', { action: 'start' })} icon={<Play size={18} />}>Start</Key>}
            {host && <Key tone="ghost" size="sm" onClick={() => doEmit('roulette')} icon={<Dices size={14} />}>Party roulette</Key>}
          </div>
        )}
        {c && (
          <>
            <div className="now-head">
              <div className="t"><b>{c.song.title}</b><span>{c.song.artist}</span></div>
              <div className="right"><SourceTag song={c.song} /></div>
            </div>
            {singer.singing && view.phase !== 'results' && (
              <div className="you-sing">
                <Mic size={16} aria-hidden /> {myPart ? `Singer ${myPart}: sing the ${myPart === 1 ? 'teal' : 'red'} lines, gold ones together` : c.mode === 'group' ? 'Chorus: every line is yours' : "You're on"}
                <span style={{ flex: 1 }} />
                {view.settings.scoring && c.song.scoring !== 'none' && (
                  <Key size="sm" tone="card" onClick={() => (singer.on ? (singer.setOn(false), singer.mic.current?.close()) : setCalib(true))} icon={singer.on ? <Mic size={14} /> : <MicOff size={14} />}>{singer.on ? 'Scoring' : 'Score me'}</Key>
                )}
              </div>
            )}
            <AnimatePresence>
              {verdict && view.phase === 'playing' && (
                <motion.div key={verdict.n} className={`line-verdict v-${verdict.v.toLowerCase()}`} initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} role="status">{verdict.v}</motion.div>
              )}
            </AnimatePresence>
            {!singer.singing && singers.length > 0 && view.phase !== 'announce' && (
              <div className="singing-now">{singers.map((p) => <Avatar key={p.pid} a={p.avatar} size={24} />)} <b>{singers.map((p) => p.name).join(' & ')}</b> {view.phase === 'results' ? 'just sang' : 'on the mic'}</div>
            )}
            {singer.on && singer.singing && view.phase === 'playing' && <div className="mic-meter"><Mic size={14} aria-hidden /><div className="meter"><i style={{ width: `${Math.min(100, singer.level * 600)}%` }} /></div></div>}
            {iPlayAudio && <RoomAudio view={view} serverNow={serverNow} emit={emit} stage={false} />}
            {playAlong && !phoneCanPlay && <p className="field-hint" style={{ padding: '0 16px' }}>This video plays on the stage only: phones cannot keep a YouTube video in step.</p>}
            {playAlong && phoneCanPlay && (audioJoined ? (
              <div className="host-deck">
                <RoomAudio view={view} serverNow={serverNow} emit={emit} stage={false} follower volume={muted ? 0 : 1} />
                <Key size="sm" tone="ghost" onClick={() => setPhoneMute(!muted)} down={muted} aria-pressed={muted} icon={muted ? <VolumeX size={14} /> : <Volume2 size={14} />}>{muted ? 'Muted on my phone' : 'Mute on my phone'}</Key>
              </div>
            ) : (
              <div className="host-deck">
                {/* Phones only let a page make sound after a tap, so the tap starts the audio. */}
                <Key size="sm" tone="hot" onClick={() => { audioContext(); setAudioJoined(true); }} icon={<Volume2 size={14} />}>Join audio</Key>
                <span className="field-hint">The track plays on every phone tonight.</span>
              </div>
            ))}
            {view.phase === 'announce' && <Spotlight singers={singers} song={c.song} mode={c.mode} />}
            {view.phase === 'playing' && (lyrics ? (
              <Lyrics lyrics={lyrics} pos={getPos} prefs={prefs} variant="phone" parts={!!MODES[c.mode].parts} myPart={myPart} onPickLine={host && c.song.sources[0]?.kind !== 'house' && lyr.lyrics ? (i) => void doEmit('lyricAnchors', { anchors: addAnchor(c.lyricAnchors, lyr.lyrics!.lines[i].t, getPos()) }) : undefined} />
            ) : <p className="empty" style={{ padding: 16 }}>{lyr.status === 'loading' ? 'Fetching lyrics…' : 'No synced lyrics for this song; follow the words on the stage screen.'}</p>)}
            {view.phase === 'playing' && <div style={{ padding: '0 16px 14px' }}><TapeScrub pos={pos} total={c.song.duration} onSeek={host ? (s) => void doEmit('control', { action: 'seek', pos: s }) : undefined} /></div>}
            {view.phase === 'results' && (
              <div className="results-card">
                {c.result ? <p className="headline">{c.result.headline}</p> : <Loading label="Counting the score" />}
                {c.scores[pid] && <ScoreReveal score={c.scores[pid]} compact />}
                {Object.entries(c.scores).filter(([p]) => p !== pid).map(([p, s]) => <p key={p} className="empty">{view.participants.find((x) => x.pid === p)?.name}: <b className="num">{s.total}</b></p>)}
                <NextUp view={view} pid={pid} calibrate={() => setCalib(true)} />
              </div>
            )}
            {view.phase === 'playing' && !singer.singing && (
              <div className="host-deck">
                <Key size="sm" onClick={() => doEmit('cheer')} icon={<Heart size={14} />}>Cheer{c.cheers ? ` · ${c.cheers}` : ''}</Key>
                <Key size="sm" tone="ghost" onClick={() => doEmit('skipVote')} down={c.skipVotes.includes(pid)} disabled={c.skipVotes.includes(pid)}>Vote to skip · {c.skipVotes.length}</Key>
                <button className="icon-btn" onClick={() => setShowLyricOpts((v) => !v)} aria-pressed={showLyricOpts} aria-label="Lyric display options" style={{ marginLeft: 'auto' }}><Type size={16} /></button>
              </div>
            )}
            {showLyricOpts && <div className="panel" style={{ margin: 12 }}><LyricSettings prefs={prefs} set={setPrefs} hasRoman={!!lyrics?.lines.some((l) => l.words.some((w) => w.roman))} hasTranslation={canTranslate(c?.song ?? null, lyr.lyrics)} wordTimed={!!lyrics?.wordTimed} note={tr.note} /></div>}
          </>
        )}
        {host && c && (
          <div className="host-deck" aria-label="Host controls">
            {view.phase === 'playing' && (
              <>
                <button className="icon-btn" onClick={() => doEmit('control', { action: 'seek', pos: Math.max(0, pos - 10) })} aria-label="Back 10 seconds"><Rewind size={16} /></button>
                {c.timeline.playing ? <Key size="sm" onClick={() => doEmit('control', { action: 'pause' })} icon={<Pause size={14} />}>Pause</Key> : <Key size="sm" tone="hot" onClick={() => doEmit('control', { action: 'play' })} icon={<Play size={14} />}>Play</Key>}
                <button className="icon-btn" onClick={() => doEmit('control', { action: 'seek', pos: pos + 10 })} aria-label="Forward 10 seconds"><FastForward size={16} /></button>
                <Key size="sm" onClick={() => doEmit('control', { action: 'skip' })} icon={<SkipForward size={14} />}>Skip</Key>
              </>
            )}
            {view.phase === 'results' && <Key size="sm" tone="hot" onClick={() => doEmit('control', { action: 'next' })} disabled={!view.queue.length} icon={<SkipForward size={14} />}>Next song</Key>}
            <Key size="sm" tone="ghost" onClick={() => doEmit('control', { action: 'end' })} icon={<Square size={14} />}>End song</Key>
            {view.phase === 'playing' && lyrics && lyr.lyrics && !c.song.key.startsWith('hb:') && <Key size="sm" tone="ghost" down={panel === 'sync'} onClick={() => setPanel(panel === 'sync' ? null : 'sync')} icon={<Timer size={14} />}>Lyrics off?</Key>}
            {(view.phase === 'playing' || view.phase === 'announce') && c.song.sources[0]?.kind === 'youtube' && <Key size="sm" tone="ghost" down={panel === 'video'} onClick={() => setPanel(panel === 'video' ? null : 'video')} icon={<Film size={14} />}>Change video</Key>}
          </div>
        )}
        {host && c && panel === 'sync' && lyrics && lyr.lyrics && view.phase === 'playing' && <div style={{ padding: '0 12px 12px' }}><SyncPanel c={c} lyrics={lyrics} raw={lyr.lyrics} getPos={getPos} emit={doEmit} onClose={() => setPanel(null)} /></div>}
        {host && c && panel === 'video' && <div style={{ padding: '0 12px 12px' }}><VideoPanel c={c} emit={doEmit} onClose={() => setPanel(null)} /></div>}
      </section>

      <div className="tabs" role="tablist">
        {(['queue', 'add', 'people', 'board', ...(host ? ['settings'] : [])] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t as typeof tab)}>{t === 'queue' ? `Queue${view.queue.length ? ` ${view.queue.length}` : ''}` : t === 'board' ? 'Scores' : t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      {/* Adding a song is always one tap away, even mid-song with the lyrics filling the screen. */}
      {tab !== 'add' && (view.settings.guestsCanQueue || host) && (
        <button className="fab" onClick={() => { setTab('add'); requestAnimationFrame(() => document.querySelector('[role=tabpanel]')?.scrollIntoView({ behavior: 'smooth' })); }}><Plus size={18} /> Add a song</button>
      )}
      <div role="tabpanel">
        {tab === 'queue' && <QueueTab view={view} pid={pid} emit={emit} />}
        {tab === 'add' && <AddTab view={view} pid={pid} emit={emit} preset={sp.get('add')} />}
        {tab === 'people' && <PeopleTab view={view} pid={pid} emit={emit} />}
        {tab === 'board' && <BoardTab view={view} />}
        {tab === 'settings' && host && <SettingsTab view={view} emit={emit} />}
      </div>
    </div>
  );
}
