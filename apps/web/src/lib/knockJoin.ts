// Join by sound (Beta): the stage announces the room code above hearing, phones nearby decode it.
// Logic copied from Chorusify's knockJoin.ts; the 18kHz band sits above the music the stage plays.
import { broadcast, listen } from '../vendor/knock/index.js';
import { ROOM_CODE } from '../../../../packages/core/src/labels.ts';

const CONFIG = { baseHz: 18000, spacingHz: 125, syncHz: 19125, symbolMs: 30, syncSymbols: 3 };
const VOLUME = 0.2;

export type KnockHandle = { stop(): void };

/** Must run from a user gesture: the browser will not start an AudioContext otherwise. */
export async function announceRoom(code: string): Promise<KnockHandle> {
  const tx = await broadcast(code.toUpperCase(), { ...CONFIG, volume: VOLUME });
  return { stop: () => tx.stop() };
}

/** `usable` is false where the mic cannot carry 18kHz (Firefox resamples to 32kHz). onCode may fire repeatedly. */
export async function listenForRoom(onCode: (code: string) => void): Promise<KnockHandle & { usable: boolean }> {
  const rx = await listen((bytes) => {
    const text = new TextDecoder().decode(bytes).trim().toUpperCase();
    // Anyone with a speaker can transmit and the CRC is no signature: shape-check before routing.
    if (ROOM_CODE.test(text)) onCode(text);
  }, CONFIG);
  return { usable: rx.usable, stop: () => rx.stop() };
}
