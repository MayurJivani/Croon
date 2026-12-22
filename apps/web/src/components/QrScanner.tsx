// Camera QR scanner on the browser's own BarcodeDetector (copied from Chorusify). Always offered:
// where BarcodeDetector is missing it says so, and the code field sits right beside it.
import { useEffect, useRef, useState } from 'react';
import { Key } from './ui.tsx';
import { roomCodeFrom } from '../../../../packages/core/src/labels.ts';

type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
type DetectorCtor = new (o?: { formats?: string[] }) => Detector;

export function QrScanner({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let frame = 0;
    const Ctor = (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (typeof Ctor !== 'function') {
      setError('This browser cannot scan QR codes. Type the code instead.');
      return;
    }
    const detector = new Ctor({ formats: ['qr_code'] });
    const tick = async () => {
      if (!active) return;
      const v = video.current;
      if (v && v.readyState === v.HAVE_ENOUGH_DATA) {
        try {
          for (const r of await detector.detect(v)) {
            // Untrusted: only a bare code or this origin's join link routes anywhere; anything else is ignored.
            const code = roomCodeFrom(r.rawValue, location.origin);
            if (code) {
              active = false;
              onScanRef.current(code);
              return;
            }
          }
        } catch {
          /* a blurred frame; try the next */
        }
      }
      frame = requestAnimationFrame(() => void tick());
    };
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!active || !video.current) return stream.getTracks().forEach((t) => t.stop());
        video.current.srcObject = stream;
        await video.current.play();
        void tick();
      } catch (err) {
        setError(err instanceof DOMException && err.name === 'NotAllowedError' ? 'Camera permission denied. Type the code instead.' : 'Could not open the camera. Type the code instead.');
      }
    })();
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="qr-scan">
      <div className="qr-view">
        <video ref={video} playsInline muted aria-label="Camera viewfinder" />
        {error && <p>{error}</p>}
      </div>
      <span className="field-hint">Point at the room's QR code</span>
      <Key type="button" tone="ghost" size="sm" onClick={onClose}>Cancel</Key>
    </div>
  );
}
