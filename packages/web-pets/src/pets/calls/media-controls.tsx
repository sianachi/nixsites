import { useEffect, useRef, type ReactElement } from 'react';

export function durationLabel(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return [hours ? String(hours) : '', pad(Math.floor(total / 60) % 60), pad(total % 60)]
    .filter(Boolean)
    .join(':');
}

export function Preview({ stream }: { readonly stream: MediaStream }): ReactElement {
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = element.current;
    if (!player) return;
    player.srcObject = stream;
    return () => {
      player.srcObject = null;
    };
  }, [stream]);
  return (
    <video
      muted
      playsInline
      autoPlay
      ref={element}
      aria-label="Live preview"
      className="max-h-48 w-full rounded-md bg-background object-contain"
    />
  );
}
