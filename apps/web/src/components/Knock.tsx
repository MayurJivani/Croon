// Join by sound (Beta). Both sides wait for a press: one makes sound, the other opens the microphone.
import { useEffect, useRef, useState } from 'react';
import { Ear, Radio } from 'lucide-react';
import { Key } from './ui.tsx';
import { announceRoom, listenForRoom, type KnockHandle } from '../lib/knockJoin.ts';

const Beta = () => <span className="src-tag" style={{ marginLeft: 8, fontSize: 9 }}>Beta</span>;

function useHandle() {
  const ref = useRef<KnockHandle | null>(null);
  useEffect(() => () => ref.current?.stop(), []);
  const stop = () => {
    ref.current?.stop();
    ref.current = null;
  };
  return { ref, stop };
}

export function KnockAnnounce({ code, size = 'sm' }: { code: string; size?: 'sm' | 'md' }) {
  const { ref, stop } = useHandle();
  const [on, setOn] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = async () => {
    if (ref.current) {
      stop();
      return setOn(false);
    }
    setFailed(false);
    try {
      ref.current = await announceRoom(code);
      setOn(true);
    } catch {
      setFailed(true);
    }
  };
  return (
    <span className="knock">
      <Key type="button" size={size} tone={on ? 'card' : 'plain'} down={on} onClick={() => void toggle()} icon={<Radio size={14} />}>
        {on ? 'Announcing by sound' : 'Announce by sound'}<Beta />
      </Key>
      <span className="field-hint">{failed ? 'This device would not play the signal. Share the code instead.' : 'Silent, above hearing. Phones tap Listen on the join page.'}</span>
    </span>
  );
}

type State = 'idle' | 'starting' | 'listening' | 'unusable' | 'denied' | 'blocked';
const LABEL: Record<State, string> = {
  idle: 'Listen for a room',
  starting: 'Starting…',
  listening: 'Listening, hold near the TV',
  unusable: 'This browser cannot hear it',
  denied: 'Microphone permission needed',
  blocked: 'Audio setup failed',
};
const HINT: Partial<Record<State, string>> = {
  unusable: 'Firefox resamples the microphone too low to hear the signal. Scan or type the code.',
  denied: 'Allow microphone access, or scan or type the code instead.',
  blocked: 'The browser refused the audio processor. Reload, or scan or type the code.',
};

export function KnockListen({ onCode }: { onCode: (code: string) => void }) {
  const { ref, stop } = useHandle();
  const [state, setState] = useState<State>('idle');
  const start = async () => {
    if (ref.current) {
      stop();
      return setState('idle');
    }
    setState('starting');
    try {
      const rx = await listenForRoom((code) => {
        // The frame repeats: stop on the first hit so the mic does not stay open behind the navigation.
        stop();
        setState('idle');
        onCode(code);
      });
      ref.current = rx;
      setState(rx.usable ? 'listening' : 'unusable');
      if (!rx.usable) stop();
    } catch (err) {
      // The mic opens before the worklet, so only these names mean permission; the rest is the worklet.
      const name = err instanceof Error ? err.name : '';
      setState(name === 'NotAllowedError' || name === 'NotFoundError' ? 'denied' : 'blocked');
    }
  };
  return (
    <span className="knock">
      <Key type="button" tone={state === 'listening' ? 'card' : 'plain'} down={state === 'listening'} disabled={state === 'starting'} onClick={() => void start()} icon={<Ear size={16} />}>
        {LABEL[state]}<Beta />
      </Key>
      {HINT[state] && <span className="field-hint">{HINT[state]}</span>}
    </span>
  );
}
