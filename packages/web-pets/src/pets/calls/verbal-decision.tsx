import { Text } from '@nix/ui';
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import type { Voice } from './voice';

const digits = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

function phrase(input: string) {
  return input
    .toLowerCase()
    .replace(/[.,!?-]/gu, ' ')
    .trim()
    .split(/\s+/u)
    .map((word) => (digits.includes(word) ? String(digits.indexOf(word)) : word))
    .join('');
}

/** A new prompt listens only to subsequent microphone transcript fragments. The code
 * distinguishes a decision from ordinary conversation. It does not identify the speaker. */
export function VerbalDecision({
  voice,
  label,
  prompt,
  approve,
  decline,
}: {
  readonly voice: Voice;
  readonly label: string;
  readonly prompt: ((code: string) => void) | undefined;
  readonly approve: () => void;
  readonly decline: () => void;
}): ReactNode {
  const [code] = useState(() =>
    String(100 + ((crypto.getRandomValues(new Uint16Array(1)).at(0) ?? 0) % 900)),
  );
  const [expired, setExpired] = useState(false);
  const decide = useEffectEvent((yes: boolean) => {
    if (yes) approve();
    else decline();
  });
  useEffect(() => {
    if (voice.signal.aborted || expired) return;
    const deadline = performance.now() + 45000;
    let pending = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const stop = voice.listen((delta) => {
      if (closed || document.hidden || voice.signal.aborted) return;
      clearTimeout(timer);
      if (pending.length <= 128) pending += delta;
      // The transport sends deltas, not finalized sentences. Wait for a pause so a
      // correction or a longer sentence cannot approve on a matching prefix.
      timer = setTimeout(() => {
        const heard = phrase(pending);
        pending = '';
        if (closed || voice.signal.aborted || document.hidden || performance.now() >= deadline)
          return;
        if (heard !== 'approve' + code && heard !== 'decline') return;
        closed = true;
        decide(heard !== 'decline');
      }, 1200);
    });
    function expire() {
      closed = true;
      setExpired(true);
    }
    const limit = setTimeout(expire, 45000);
    document.addEventListener('visibilitychange', expire);
    const announce = setTimeout(() => {
      if (!closed && !voice.signal.aborted && !document.hidden) prompt?.(code);
    }, 0);
    return () => {
      closed = true;
      stop();
      clearTimeout(limit);
      clearTimeout(timer);
      clearTimeout(announce);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [code, expired, prompt, voice]);

  return (
    <Text role="status" aria-label={label} variant="note">
      {expired
        ? 'Voice approval expired. Use the buttons below.'
        : 'Say “Approve ' + code + '” or “Decline” within 45 seconds.'}
    </Text>
  );
}
