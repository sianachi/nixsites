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

  it('opens on the pet chat, playing, and switches view on both devices', async () => {
    stubAppearance({});
    render(<LandingPage onSignIn={() => undefined} demo />);

    expect(screen.getByRole('button', { name: 'Pet chat' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(sources()).toEqual(['/landing/pet.gif', '/landing/pet-phone.gif']);

    await userEvent.click(screen.getByRole('button', { name: 'Chart' }));
    expect(sources()).toEqual(['/landing/chart.gif', '/landing/chart-phone.gif']);
    expect(screen.getByText('Count the launch tasks by status.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Stop GIFs' }));
    expect(sources()).toEqual(['/landing/chart-still.webp', '/landing/chart-phone-still.webp']);
    expect(screen.getByRole('button', { name: 'Play GIFs' })).toBeInTheDocument();
  });

  it('shows the dark recordings and stills in the dark theme', async () => {
    stubAppearance({});
    render(<LandingPage onSignIn={() => undefined} demo />);

    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(sources()).toEqual(['/landing/pet-dark.gif', '/landing/pet-phone-dark.gif']);
    expect(document.querySelector('img.more-shot')).toHaveAttribute(
      'src',
      '/landing/view-homebase-dark.avif',
    );
    expect(screen.queryByRole('button', { name: 'Group chat' })).toBeNull();
  });

  it('shows stills to a device that asks for less motion, until Play', async () => {
    stubAppearance({ lessMotion: true });
    render(<LandingPage onSignIn={() => undefined} demo />);

    expect(sources()).toEqual(['/landing/pet-still.webp', '/landing/pet-phone-still.webp']);
    await userEvent.click(screen.getByRole('button', { name: 'Play GIFs' }));
    expect(sources()).toEqual(['/landing/pet.gif', '/landing/pet-phone.gif']);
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
    stubAppearance({});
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
