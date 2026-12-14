// Singing score. The phone measures pitch frames; this turns frames into a score. It runs on the
// server for anything that is saved, so a leaderboard entry is computed, not claimed.
//
// Fairness rules, deliberately:
// - Octave-agnostic: a bass singing a soprano line an octave down is on pitch.
// - Latency-agnostic: the best constant offset in ±400 ms is found first, so a slow Bluetooth
//   speaker or a laggy phone mic does not cost points.
// - Unvoiced frames count as missed notes, never as wrong ones, so a noisy room is not punished
//   twice once the calibration floor has gated it.
import { sungEnd, type Line, type Target } from './lyrics.ts';

/** One measurement: song time (s), detected MIDI pitch (null = no voice). */
export type Frame = [t: number, midi: number | null];

export type Score = {
  kind: 'full' | 'lite';
  total: number;
  pitch: number | null;
  timing: number;
  stability: number;
  completion: number;
  consistency: number;
  /** The latency the scorer absorbed, ms. Shown so people can see the correction happened. */
  offsetMs: number;
  /** Lines rated Perfect (pitch, sung through, on time), out of `lines`. */
  perfect: number;
  lines: number;
  grade: Grade;
};

export type Grade = 'S' | 'A' | 'B' | 'C' | 'D';
export const GRADE_NAME: Record<Grade, string> = { S: 'Headliner', A: 'Encore', B: 'Crowd pleaser', C: 'Open mic', D: 'Shower solo' };
export const gradeOf = (total: number): Grade => (total >= 90 ? 'S' : total >= 80 ? 'A' : total >= 68 ? 'B' : total >= 50 ? 'C' : 'D');

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** Distance in semitones ignoring octave, 0..6. */
export const pcDistance = (a: number, b: number) => Math.abs((((a - b) % 12) + 18) % 12 - 6);
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const sd = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/** Frames inside [from, to), assuming frames are sorted by time. */
function between(frames: Frame[], from: number, to: number, shift: number) {
  const out: Frame[] = [];
  for (const f of frames) {
    const t = f[0] + shift;
    if (t >= to) break;
    if (t >= from) out.push(f);
  }
  return out;
}

const hit = (sung: number, target: number) => clamp01(1.5 - pcDistance(sung, target)); // full credit within half a semitone

function pitchAt(frames: Frame[], ts: Target[], shift: number) {
  const per: number[] = [];
  for (const n of ts) {
    const fs = between(frames, n.t, n.t + n.d, shift);
    if (!fs.length) continue;
    per.push(mean(fs.map((f) => (f[1] === null ? 0 : hit(f[1], n.note)))));
  }
  return per;
}

// Nearest-to-zero first, so ties keep the uncorrected timing.
const OFFSETS = Array.from({ length: 17 }, (_, i) => -0.4 + i * 0.05).sort((a, b) => Math.abs(a) - Math.abs(b));

/**
 * The 50 ms grid only gets the latency roughly right, and long notes leave it a flat plateau.
 * Note changes are sharp: the median gap between each new note and the first frame that hears it,
 * less half a frame (on average a frame lands half an interval after a change), is the latency to 1 ms.
 */
function refineShift(frames: Frame[], ts: Target[], shift: number) {
  const gaps: number[] = [];
  ts.forEach((n, i) => {
    const prev = ts[i - 1];
    if (!prev || pcDistance(prev.note, n.note) < 1) return;
    const f = between(frames, n.t - 0.1, n.t + Math.min(n.d, 0.2), shift).find((x) => x[1] !== null && pcDistance(x[1], n.note) <= 0.5);
    if (f) gaps.push(f[0] - n.t);
  });
  if (gaps.length < 4) return shift;
  const step = frames.slice(1).map((f, i) => f[0] - frames[i][0]).sort((a, b) => a - b)[frames.length >> 1] ?? 0;
  const late = gaps.sort((a, b) => a - b)[gaps.length >> 1] - step / 2;
  return Math.max(-0.4, Math.min(0.4, -late));
}

/**
 * In tune without a melody: how close held notes sit to a semitone, after the singer's own overall
 * tuning is taken out (a circular mean), so a whole song a little sharp is not punished. 0..1.
 */
export function intonation(frames: Frame[]): number {
  const ms = frames.map((f) => f[1]).filter((m): m is number => m !== null);
  if (ms.length < 3) return 0;
  const frac = ms.map((m) => m - Math.round(m));
  const ang = Math.atan2(mean(frac.map((x) => Math.sin(2 * Math.PI * x))), mean(frac.map((x) => Math.cos(2 * Math.PI * x))));
  const tune = ang / (2 * Math.PI);
  return mean(frac.map((x) => clamp01(1 - Math.max(0, Math.abs(((x - tune + 1.5) % 1) - 0.5) - 0.12) / 0.3)));
}

/** A line rated 0..1 on pitch (against notes when known, in tune otherwise), how much of it was sung, and when it started. */
export function rateLine(frames: Frame[], l: Line, wordTimed: boolean, ts: Target[] = [], shift = 0): number {
  const end = sungEnd(l, wordTimed);
  const fs = between(frames, l.t, end, shift);
  if (!fs.length) return 0;
  const voiced = fs.filter((f) => f[1] !== null);
  const cover = clamp01(voiced.length / fs.length / 0.7);
  const near = between(frames, l.t - 0.4, l.t + 0.8, shift);
  const i = near.findIndex((f, k) => f[1] !== null && (k === 0 || near[k - 1][1] === null));
  // Voiced from the start of the window: sung straight through from the line before, no onset to judge.
  const timing = i < 0 ? 0 : i === 0 && near[0][0] + shift < l.t - 0.3 ? 0.8 : clamp01(1 - Math.max(0, Math.abs(near[i][0] + shift - l.t) - 0.15) / 0.5);
  const notes = ts.filter((n) => n.t >= l.t - 0.01 && n.t < end);
  const pitch = notes.length ? mean(pitchAt(frames, notes, shift)) : intonation(voiced);
  return 0.4 * pitch + 0.3 * cover + 0.3 * timing;
}

export const PERFECT = 0.8;
export const lineVerdict = (r: number) => (r >= PERFECT ? 'Perfect' : r >= 0.6 ? 'Great' : r >= 0.35 ? 'Good' : 'Miss');

/** Full scoring against pitch targets. `lines` (optional) adds the perfect-line count. */
export function scoreFull(frames: Frame[], ts: Target[], lines: Line[] = [], wordTimed = true): Score {
  frames = [...frames].sort((a, b) => a[0] - b[0]);
  let shift = 0, bestAcc = -1;
  for (const s of OFFSETS) {
    const acc = mean(pitchAt(frames, ts, s));
    if (acc > bestAcc + 1e-9) {
      bestAcc = acc;
      shift = s;
    }
  }
  shift = refineShift(frames, ts, shift);
  const per = pitchAt(frames, ts, shift);
  const pitch = mean(per);

  const timing: number[] = [], stab: number[] = [];
  let done = 0;
  ts.forEach((n, i) => {
    const inside = between(frames, n.t, n.t + n.d, shift);
    const voiced = inside.filter((f) => f[1] !== null);
    if (inside.length && voiced.length / inside.length >= 0.3) done++;
    // Timing: when did the singer arrive on this note's pitch? A repeated pitch carries no onset
    // information in legato singing, so those notes are left out rather than guessed.
    const prev = ts[i - 1];
    if (!(prev && pcDistance(prev.note, n.note) === 0 && prev.t + prev.d >= n.t - 0.05)) {
      const arrive = between(frames, n.t - 0.35, n.t + Math.min(n.d, 0.6), shift).find((f) => f[1] !== null && pcDistance(f[1], n.note) <= 1);
      timing.push(arrive ? clamp01(1 - Math.max(0, Math.abs(arrive[0] + shift - n.t) - 0.05) / 0.3) : 0);
    }
    if (voiced.length >= 3) {
      const ms = voiced.map((f) => f[1] as number);
      const centre = ms[Math.floor(ms.length / 2)];
      stab.push(clamp01(1 - sd(ms.map((m) => centre + ((((m - centre) % 12) + 18) % 12) - 6)) / 0.9));
    }
  });
  const completion = ts.length ? done / ts.length : 0;
  const consistency = per.length > 4 ? clamp01(1 - sd(per) * 1.6) : mean(per);
  const t = mean(timing), s = mean(stab);
  const perfect = lines.filter((l) => rateLine(frames, l, wordTimed, ts, shift) >= PERFECT).length;
  const perfectShare = lines.length ? perfect / lines.length : per.length ? per.filter((x) => x >= 0.85).length / ts.length : 0;
  const total = Math.round(100 * (0.4 * pitch + 0.2 * t + 0.1 * s + 0.15 * completion + 0.15 * perfectShare));
  return finish('full', total, pitch, t, s, completion, consistency, shift, perfect, lines.length);
}

/**
 * Lite scoring for songs without melody data (line-timed lyrics only): did you sing when the lyric
 * said to, in tune, how steadily, and how much of it. Pitch here is in tune, not the right note, and the UI says so.
 */
export function scoreLite(frames: Frame[], lines: Line[], wordTimed = false): Score {
  frames = [...frames].sort((a, b) => a[0] - b[0]);
  const coverage = (s: number) =>
    mean(lines.map((l) => {
      const fs = between(frames, l.t, l.end, s);
      return fs.length ? fs.filter((f) => f[1] !== null).length / fs.length : 0;
    }));
  let shift = 0, best = -1;
  for (const s of OFFSETS) {
    const c = coverage(s);
    if (c > best + 1e-9) {
      best = c;
      shift = s;
    }
  }
  let done = 0;
  const timing: number[] = [], stab: number[] = [];
  for (const l of lines) {
    const fs = between(frames, l.t - 0.4, l.end, shift);
    const voiced = fs.filter((f) => f[1] !== null);
    if (voiced.length / Math.max(1, between(frames, l.t, l.end, shift).length) >= 0.35) done++;
    if (!voiced.length) continue;
    // Onset = voice starting after a breath. Singing straight through from the previous line gives
    // no onset to judge, so that line is left out of timing.
    const onset = fs.find((f) => {
      if (f[1] === null) return false;
      const k = frames.indexOf(f);
      return k === 0 || frames[k - 1][1] === null || f[0] - frames[k - 1][0] > 0.12;
    });
    if (onset) timing.push(clamp01(1 - Math.max(0, Math.abs(onset[0] + shift - l.t) - 0.1) / 0.5));
    // Steadiness: how little the pitch jitters frame to frame within voiced runs.
    const jumps: number[] = [];
    for (let i = 1; i < voiced.length; i++) jumps.push(Math.min(pcDistance(voiced[i][1]!, voiced[i - 1][1]!), 3));
    if (jumps.length >= 3) stab.push(clamp01(1 - mean(jumps) / 1.5));
  }
  const completion = lines.length ? done / lines.length : 0;
  const t = mean(timing), s = mean(stab);
  const pitch = intonation(lines.flatMap((l) => between(frames, l.t, l.end, shift)));
  const perfect = lines.filter((l) => rateLine(frames, l, wordTimed, [], shift) >= PERFECT).length;
  const total = Math.round(100 * (0.25 * completion + 0.25 * t + 0.2 * pitch + 0.1 * s + 0.2 * (lines.length ? perfect / lines.length : 0)));
  return finish('lite', total, pitch, t, s, completion, s, shift, perfect, lines.length);
}

function finish(kind: Score['kind'], total: number, pitch: number | null, timing: number, stability: number, completion: number, consistency: number, shift: number, perfect: number, lines: number): Score {
  const pct = (x: number) => Math.round(x * 100);
  return {
    kind,
    total: Math.max(0, Math.min(100, total)),
    pitch: pitch === null ? null : pct(pitch),
    timing: pct(timing),
    stability: pct(stability),
    completion: pct(completion),
    consistency: pct(consistency),
    offsetMs: Math.round(shift * -1000),
    perfect,
    lines,
    grade: gradeOf(total),
  };
}

/** Upper bound on frames a performance may submit: 25 a second over the song, plus slack. */
export const maxFrames = (durationSec: number) => Math.ceil((durationSec + 30) * 25);
