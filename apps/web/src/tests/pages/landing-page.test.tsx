import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@nix/web-foundation/lib/session-store';

import { LandingPage } from '../../pages/landing-page';

const sources = (): (string | null)[] =>
  [...document.querySelectorAll('#work-screen img.screen')].map((image) =>
    image.getAttribute('src'),
  );

function stubAppearance(wants: { dark?: boolean; lessMotion?: boolean }): void {
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), {
      matches: (query.includes('dark') ? wants.dark : wants.lessMotion) ?? false,
    }),
  );
}

beforeEach(() => {
  useSessionStore.setState({ status: 'anonymous', error: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
});

describe('the landing page', () => {
  it('signs in from the top bar', async () => {
    const onSignIn = vi.fn();
    render(<LandingPage onSignIn={onSignIn} demo />);

    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('starts in the device appearance and switches between light and dark', async () => {
    stubAppearance({ dark: true });
    render(<LandingPage onSignIn={() => undefined} demo />);
    expect(document.documentElement).not.toHaveAttribute('data-theme');

    await userEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('offers the demo only where the install has one', () => {
    const { unmount } = render(<LandingPage onSignIn={() => undefined} demo />);
    expect(screen.getByRole('link', { name: 'Try the demo' })).toHaveAttribute('href', '/demo');
    unmount();

    render(<LandingPage onSignIn={() => undefined} demo={false} />);
    expect(screen.queryByRole('link', { name: 'Try the demo' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Install Nix' })).toBeInTheDocument();
  });

  it('opens on the board, playing, and switches view on both devices', async () => {
    stubAppearance({});
    render(<LandingPage onSignIn={() => undefined} demo />);

    expect(screen.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
    expect(sources()).toEqual(['/landing/board.gif', '/landing/board-phone.gif']);

    await userEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    expect(sources()).toEqual(['/landing/calendar.gif', '/landing/calendar-phone.gif']);
    expect(screen.getByText('See the same tasks on their due dates.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Stop GIFs' }));
    expect(sources()).toEqual([
      '/landing/calendar-still.webp',
      '/landing/calendar-phone-still.webp',
    ]);
    expect(screen.getByRole('button', { name: 'Play GIFs' })).toBeInTheDocument();
  });

  it('shows stills to a device that asks for less motion, until Play', async () => {
    stubAppearance({ lessMotion: true });
    render(<LandingPage onSignIn={() => undefined} demo />);

    expect(sources()).toEqual(['/landing/board-still.webp', '/landing/board-phone-still.webp']);
    await userEvent.click(screen.getByRole('button', { name: 'Play GIFs' }));
    expect(sources()).toEqual(['/landing/board.gif', '/landing/board-phone.gif']);
  });

  it('never downloads the desktop captures a phone hides', () => {
    render(<LandingPage onSignIn={() => undefined} demo />);

    const hiddenOnPhone = [
      ...document.querySelectorAll('.desktop-device img:not([src$="brand.webp"])'),
    ];
    expect(hiddenOnPhone).toHaveLength(2);
    for (const image of hiddenOnPhone) expect(image).toHaveAttribute('loading', 'lazy');
  });

  it('shows another view on both devices from the list', async () => {
    render(<LandingPage onSignIn={() => undefined} demo />);

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Workspace view' }),
      'Timeline',
    );
    expect(screen.getByAltText('Timeline in the desktop workspace')).toHaveAttribute(
      'src',
      '/landing/view-timeline.avif',
    );
    expect(screen.getByAltText('Timeline in the mobile workspace')).toHaveAttribute(
      'src',
      '/landing/view-timeline-phone.avif',
    );
  });
});
