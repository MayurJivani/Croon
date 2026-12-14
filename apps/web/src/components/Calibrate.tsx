// Microphone setup before scoring: one tap, a moment of quiet to set the noise gate, then a sung
// note to prove detection works. It never blocks singing: a weak result can still be used.
import { useEffect, useState } from 'react';
import { Mic as MicIcon, X } from 'lucide-react';
import { Mic, listMics, savedCalibration } from '../audio/mic.ts';
import { audioContext } from '../audio/engines.ts';
import { Key } from './ui.tsx';
import { noteName } from '../../../../packages/core/src/lyrics.ts';

type Step = 'intro' | 'quiet' | 'sing' | 'done' | 'weak' | 'error';

export function Calibrate({ onReady, onClose }: { onReady(mic: Mic): void; onClose(): void }) {
  const saved = savedCalibration();
  const [step, setStep] = useState<Step>('intro');
  const [mics, setMics] = useState<{ id: string; label: string }[]>([]);
  const [device, setDevice] = useState<string | null>(saved?.deviceId ?? null);
  const [echo, setEcho] = useState(saved?.echo ?? true);
  const [level, setLevel] = useState(0);
  const [note, setNote] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [mic] = useState(() => new Mic());

  useEffect(() => void listMics().then(setMics).catch(() => {}), [step]);

  const run = async () => {
    audioContext(); // inside the tap, so the browser lets the audio context run
    try {
      await mic.open(device, echo);
      setStep('quiet');
      await mic.measureFloor(saved ? 800 : 1500);
      setStep('sing');
      const ok = await mic.checkVoice(6000, (l, m) => {
        setLevel(l);
        setNote(m);
      });
      if (ok) mic.remember(device, echo);
      setStep(ok ? 'done' : 'weak');
    } catch (e) {
      setErr((e as Error).message);
      setStep('error');
    }
  };
  useEffect(() => {
    if (step === 'done') {
      const t = setTimeout(() => onReady(mic), 700);
      return () => clearTimeout(t);
    }
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="calib" aria-labelledby="calib-h">
      <header>
        <h2 id="calib-h"><MicIcon size={18} aria-hidden /> Mic check</h2>
        <button className="icon-btn" onClick={() => { mic.close(); onClose(); }} aria-label="Close microphone setup"><X size={18} /></button>
      </header>
      {step === 'intro' && (
        <>
          <p className="calib-step">Tap start, stay quiet for a second, then sing "laaa". Nothing is recorded.</p>
          <Key tone="hot" size="lg" onClick={run} icon={<MicIcon size={16} />}>Start</Key>
          <details>
            <summary className="field-label" style={{ cursor: 'pointer' }}>Options</summary>
            {mics.length > 1 && (
              <label className="field">
                <span className="field-label">Microphone</span>
                <select value={device ?? ''} onChange={(e) => setDevice(e.target.value || null)}>
                  <option value="">Default microphone</option>
                  {mics.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
            )}
            <label className="check"><input type="checkbox" checked={echo} onChange={(e) => setEcho(e.target.checked)} /> Cancel this phone's own speakers (turn off with headphones)</label>
            <p className="field-hint">Scoring listens for your pitch and timing, any octave. Your phone turns sound into notes on the spot; only the notes are sent.</p>
          </details>
        </>
      )}
      {step === 'quiet' && <p className="calib-step big">Stay quiet…</p>}
      {step === 'sing' && (
        <>
          <p className="calib-step big">Now sing "laaa"</p>
          <div className="meter" aria-hidden><i style={{ width: `${Math.min(100, level * 600)}%` }} /></div>
          <p className="calib-note">{note ? `Hearing ${noteName(Math.round(note))}` : 'Listening…'}</p>
        </>
      )}
      {step === 'done' && <p className="calib-step big">Got you. Scoring is on.</p>}
      {step === 'weak' && (
        <>
          <p className="calib-step">Croon barely heard you. Hold the phone closer and try again, or use it anyway.</p>
          <div className="row">
            <Key tone="hot" onClick={run}>Try again</Key>
            <Key onClick={() => onReady(mic)}>Use anyway</Key>
          </div>
        </>
      )}
      {step === 'error' && (
        <>
          <p className="calib-step" role="alert">{err}</p>
          <Key onClick={() => setStep('intro')}>Back</Key>
        </>
      )}
    </section>
  );
}
