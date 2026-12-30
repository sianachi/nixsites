import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PetProfile } from '@nix/api-client';
import { PetGroups, PetPortraitChoice, usePetPreviews } from '../../pets/pet-portrait-choice';

type Appearance = PetProfile['appearance'];

function Choice({
  appearance,
  choose,
}: {
  readonly appearance: Appearance;
  readonly choose: () => void;
}) {
  const previews = usePetPreviews();
  return (
    <>
      {previews.control}
      <PetPortraitChoice
        group="pets"
        name="Example"
        appearance={appearance}
        motion={previews.motion}
        checked={false}
        onSelect={choose}
      />
    </>
  );
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('companion picker playback', () => {
  let media: EventTarget & { matches: boolean };
  beforeEach(() => {
    vi.useFakeTimers();
    media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => media);
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('names the three icon controls and marks the active category', () => {
    const select = vi.fn();
    render(<PetGroups group="Blobs" select={select} />);
    const types = within(screen.getByRole('group', { name: 'Companion type' }));
    for (const name of ['Animals', 'Blobs', 'Humans']) {
      const button = types.getByRole('button', { name, pressed: name === 'Blobs' });
      expect(button).toHaveAttribute('title', name);
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      fireEvent.click(button);
      expect(select).toHaveBeenLastCalledWith(name);
    }
  });

  it.each([
    ['owl', 'animals'],
    ['cat', 'animals'],
    ['human-01', 'humans'],
  ] as const)(
    'animates %s before selection and greets on hover using only the compact sheet',
    (appearance, group) => {
      const choose = vi.fn();
      const { container } = render(<Choice appearance={appearance} choose={choose} />);
      const option = screen.getByRole('radio', { name: 'Example' });
      const sprite = container.querySelector(`image[href="/pets/picker-${group}.webp"]`);
      if (!sprite) throw new Error('Expected a picker sprite');
      expect(container.querySelector('image[href*="-atlas."]')).toBeNull();
      expect(container.querySelectorAll('image')).toHaveLength(2);
      fireEvent.load(sprite);
      expect(container.querySelectorAll('image')).toHaveLength(1);
      const rest = sprite.getAttribute('x');
      const seen = new Set([rest]);
      for (let i = 0; i < 24; i++) {
        advance(150);
        seen.add(sprite.getAttribute('x'));
      }
      expect(seen.size).toBeGreaterThan(2);
      fireEvent.pointerOver(option, { pointerType: 'mouse' });
      const greeting = sprite.getAttribute('x');
      expect(greeting).not.toBe(rest);
      advance(255);
      expect(sprite.getAttribute('x')).not.toBe(greeting);
      fireEvent.pointerOut(option);
      expect(sprite.getAttribute('x')).toBe(rest);
      expect(option).not.toBeChecked();
      expect(choose).not.toHaveBeenCalled();
      fireEvent.click(option);
      expect(choose).toHaveBeenCalledOnce();
    },
  );

  it('keeps a custom tint through focus, pause and replay without choosing the blob', () => {
    const choose = vi.fn();
    const { container } = render(<Choice appearance="blob-01-ab01f2" choose={choose} />);
    const option = screen.getByRole('radio', { name: 'Example' });
    const body = () => container.querySelector('[data-body]');
    const angle = () => body()?.parentElement?.getAttribute('transform');
    const rest = angle();
    act(() => {
      option.focus();
    });
    expect(option).toHaveFocus();
    expect(angle()).not.toBe(rest);
    expect(body()).toHaveAttribute('fill', '#' + 'ab01f2');
    fireEvent.click(screen.getByRole('button', { name: 'Pause companion previews' }));
    expect(angle()).toBe(rest);
    advance(5000);
    expect(angle()).toBe(rest);
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Play companion previews' }));
    advance(350);
    expect(angle()).not.toBe(rest);
    expect(body()).toHaveAttribute('fill', '#' + 'ab01f2');
    expect(choose).not.toHaveBeenCalled();
  });

  it('uses only still artwork when system motion is reduced and honours changes while open', () => {
    media.matches = true;
    const { container, unmount } = render(<Choice appearance="human-19" choose={vi.fn()} />);
    fireEvent.pointerOver(screen.getByRole('radio'), { pointerType: 'mouse' });
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('image')).toHaveAttribute('href', '/pets/human-19.webp');
    expect(container.querySelectorAll('image')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    act(() => {
      media.matches = false;
      media.dispatchEvent(new Event('change'));
    });
    expect(container.querySelector('image[href="/pets/picker-humans.webp"]')).toBeInTheDocument();
    act(() => {
      media.matches = true;
      media.dispatchEvent(new Event('change'));
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(container.querySelectorAll('image')).toHaveLength(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
