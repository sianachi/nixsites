import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PetAvatar } from '../../pets/pet-avatar';

describe('animated companion artwork', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('uses just the small human portrait for a still thumbnail', () => {
    render(<PetAvatar appearance="human-01" label="Jules" motion="reduced" size="compact" />);
    const portrait = screen.getByRole('img', { name: 'Jules' });
    expect(portrait.querySelectorAll('image')).toHaveLength(1);
    expect(portrait.querySelector('image')).toHaveAttribute('href', '/pets/human-01.webp');
  });

  it('keeps the portrait visible until the sheet loads and shows distinct still reactions', () => {
    const { rerender } = render(
      <PetAvatar appearance="human-19" label="Ellis" state="working" motion="reduced" />,
    );
    const avatar = screen.getByRole('img', { name: 'Ellis' });
    const sheet = avatar.querySelector('image[href="/pets/human-19-atlas.webp"]');
    if (!sheet) throw new Error('Missing animation sheet for Ellis');
    expect(avatar.querySelector('image[href="/pets/human-19.webp"]')).toBeInTheDocument();
    fireEvent.load(sheet);
    expect(avatar.querySelectorAll('image')).toHaveLength(1);
    const working = sheet.parentElement?.getAttribute('viewBox');
    expect(working).toBeTruthy();
    rerender(<PetAvatar appearance="human-19" label="Ellis" state="success" motion="reduced" />);
    expect(avatar.querySelector('svg')?.getAttribute('viewBox')).not.toBe(working);
  });

  it('changes the talking pose while retaining the selected body and iris colour', () => {
    vi.useFakeTimers();
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const { rerender } = render(
      <PetAvatar appearance="blob-01-0123ab" label="Dew" state="speaking" />,
    );
    const avatar = screen.getByRole('img', { name: 'Dew' });
    const mouth = () => avatar.querySelector('[data-expression]')?.innerHTML;
    const first = mouth();
    expect(first).toBeTruthy();
    act(() => {
      vi.advanceTimersToNextTimer();
    });
    expect(mouth()).not.toBe(first);
    const checkColour = (hex: string) => {
      expect(avatar.querySelector('[data-body]')).toHaveAttribute('fill', '#' + hex);
      const irises = avatar.querySelectorAll('[data-iris]');
      expect(irises).toHaveLength(2);
      for (const iris of irises) expect(iris).toHaveAttribute('fill', '#' + hex);
    };
    checkColour('0123ab');
    expect(avatar.querySelector('[data-expression]')).toHaveAttribute('stroke', 'white');
    const second = mouth();
    rerender(<PetAvatar appearance="blob-01-fffabc" label="Dew" state="speaking" />);
    checkColour('fffabc');
    expect(mouth()).toBe(second);
    expect(avatar.querySelector('[data-expression]')).not.toHaveAttribute('stroke', 'white');
  });

  it('announces the selected companion when no custom label is supplied', () => {
    const { rerender } = render(<PetAvatar appearance="human-01" motion="reduced" />);
    expect(screen.getByRole('img', { name: 'Jules companion' })).toBeInTheDocument();
    rerender(<PetAvatar appearance="blob-01-0123ab" motion="reduced" />);
    expect(screen.getByRole('img', { name: 'Dew companion' })).toBeInTheDocument();
  });

  it('hides decorative companions from assistive technology', () => {
    render(<PetAvatar appearance="blob-19-cab123" label="" motion="reduced" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
