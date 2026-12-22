// Display constants shared by server and browser, kept free of zod so the browser bundle stays small.

export const SOURCE_LABEL = {
  house: 'House band arrangement',
  karaoke: 'Karaoke video',
  instrumental: 'Instrumental video',
  original: 'Original recording (vocals included)',
  file: 'Your file',
} as const;

export const LYRIC_STYLES = ['classic', 'word', 'line', 'cinematic', 'dual', 'karaoke'] as const;
export type LyricStyle = (typeof LYRIC_STYLES)[number];

export type RoomSettings = {
  scoring: boolean;
  maxPerPerson: number;
  guestsCanQueue: boolean;
  skipRatio: number;
  autoAdvance: boolean;
  /** Croon's lyrics under a video on the stage: auto (only when the video has none of its own), always, or never (video only). */
  stageLyrics: 'auto' | 'on' | 'off';
  /** Where the track plays: only the stage (or the host's device without one), or on every phone in step with it. */
  audioOut: 'stage' | 'all';
  /** The host sings like everyone else, or the host's device is only the screen and the controls. */
  hostRole: 'singer' | 'screen';
  /** Lyric style on the stage; 'auto' picks by song (a wipe for word-timed audio, whole lines otherwise). */
  stageLyricStyle: 'auto' | LyricStyle;
};

export const DEFAULT_SETTINGS: RoomSettings = { scoring: true, maxPerPerson: 3, guestsCanQueue: true, skipRatio: 0.6, autoAdvance: false, stageLyrics: 'auto', audioOut: 'stage', hostRole: 'singer', stageLyricStyle: 'auto' };

/** Avatar glyphs are names of drawn icons (the web maps them to its icon set), never emoji. */
export const AVATAR_GLYPHS = ['mic', 'music', 'star', 'heart', 'moon', 'sun', 'zap', 'flame', 'crown', 'guitar', 'drum', 'headphones'] as const;
export const AVATAR_COLORS = ['#ff4f2e', '#ffc23d', '#2ec4b6', '#b388eb', '#ff8fab', '#7bd389', '#4cc9f0', '#f2e8dc'];

export const ROOM_CODE = /^[A-Z]{4}$/;
/** A room code from scanned or heard text: a bare code or this origin's /r/{code} link, else null. */
export function roomCodeFrom(raw: string, origin: string): string | null {
  const text = raw.trim().toUpperCase();
  if (ROOM_CODE.test(text)) return text;
  try {
    const u = new URL(raw.trim());
    const m = /^\/r\/([A-Za-z]{4})\/?$/.exec(u.pathname);
    return u.origin === origin && m ? m[1].toUpperCase() : null;
  } catch {
    return null;
  }
}
