import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@nix/web-foundation/lib/session-store';

import { LandingPage } from '../../pages/landing-page';

function stubAppearance(wants: { dark?: boolean; lessMotion?: boolean; phone?: boolean }): void {
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query.includes('min-width')
        ? !wants.phone
        : ((query.includes('dark') ? wants.dark : wants.lessMotion) ?? false),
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
  it('names the welcome heading and companion button separately', () => {
    render(<LandingPage onSignIn={() => undefined} demo />);
    const title = 'Welcome to YOUR workspace';
    const heading = screen.getByRole('heading', { level: 1, name: title });
    expect(heading).toHaveAttribute('aria-label', title);
    expect(screen.getByRole('button', { name: 'Choose your companion' })).toBeVisible();
  });

  it('starts on Homebase in the device appearance and switches the preview with the theme', async () => {
    stubAppearance({ dark: true });
    render(<LandingPage onSignIn={() => undefined} demo />);
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    await userEvent.click(screen.getByRole('button', { name: 'Gallery' }));
    const home = screen.getByRole('img', { name: 'Homebase in the desktop workspace' });
    expect(home).toHaveAttribute('src', '/landing/view-homebase-dark.avif');

    await userEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(home).toHaveAttribute('src', '/landing/view-homebase.avif');
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('links to the project creator from the footer', () => {
    render(<LandingPage onSignIn={() => undefined} demo />);
    const support = screen.getByRole('link', { name: 'Buy me a coffee' });
    expect(support).toHaveAttribute('href', 'https://buymeacoffee.com/osi_codes');
    expect(support).toHaveAttribute('target', '_blank');
    expect(support).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('links to the publishing guide and previews the live docs in the selected theme', async () => {
    stubAppearance({});
    render(<LandingPage onSignIn={() => undefined} demo />);
    expect(screen.getByRole('link', { name: 'Read the publishing guide' })).toHaveAttribute(
      'href',
      'https://nix.nixsites.com/sites/publishing/',
    );
    const example = screen.getByRole('link', { name: 'Explore the live Nix docs' });
    expect(example).toHaveAttribute('href', 'https://nix.nixsites.com/');
    const preview = example.querySelector('img');
    expect(preview).toHaveAttribute('src', '/landing/published-docs.webp');
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(preview).toHaveAttribute('src', '/landing/published-docs-dark.webp');
  });

  it('offers the demo only where the install has one and always delegates sign-in', async () => {
    const onSignIn = vi.fn();
    const { unmount } = render(<LandingPage onSignIn={onSignIn} demo />);
    expect(screen.getByRole('link', { name: 'Try the demo' })).toHaveAttribute('href', '/demo');
    unmount();

    render(<LandingPage onSignIn={onSignIn} demo={false} />);
    expect(screen.queryByRole('link', { name: 'Try the demo' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Install Nix' })).toHaveAttribute(
      'href',
      'https://github.com/sianachi/nixsites#install',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('keeps the example checklist and Pip’s advice in sync when checking and undoing tasks', async () => {
    const user = userEvent.setup();
    render(<LandingPage onSignIn={() => undefined} demo />);
    const pressKit = screen.getByRole('checkbox', { name: 'Prepare the press kit' });
    const suggestion = screen.getByRole('status', { name: 'Pip’s suggestion' });
    expect(pressKit).not.toBeChecked();
    expect(screen.getByText('2 of 4')).toBeVisible();
    await user.click(pressKit);
    expect(pressKit).toBeChecked();
    expect(suggestion).toHaveTextContent('Ready to send the news?');
    await user.click(screen.getByRole('checkbox', { name: 'Send the launch email' }));
    expect(screen.getByText('4 of 4')).toBeVisible();
    expect(suggestion).toHaveTextContent('Happy launch day!');
    await user.click(pressKit);
    expect(suggestion).toHaveTextContent('The press kit is next.');
  });

  it('keeps undo local to the launch example and restores one task at a time', async () => {
    const user = userEvent.setup();
    render(<LandingPage onSignIn={() => undefined} demo />);
    const pressKit = screen.getByRole('checkbox', { name: 'Prepare the press kit' });
    const email = screen.getByRole('checkbox', { name: 'Send the launch email' });
    await user.click(pressKit);
    await user.click(email);
    await user.keyboard('{Control>}z{/Control}');
    expect(email).not.toBeChecked();
    expect(pressKit).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(pressKit).not.toBeChecked();
    expect(screen.getByText('2 of 4')).toBeVisible();
  });

  it('closes the site menu on navigation and returns focus on Escape', async () => {
    const user = userEvent.setup();
    render(<LandingPage onSignIn={() => undefined} demo />);
    const menu = screen.getByRole('button', { name: 'Site menu' });
    await user.click(menu);
    const companion = screen.getByRole('link', { name: 'Companion' });
    expect(companion).toHaveAttribute('href', '#companion');
    companion.focus();
    await user.keyboard('{Escape}');
    expect(menu).toHaveFocus();
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    await user.click(menu);
    await user.click(companion);
    expect(menu).toHaveAttribute('aria-expanded', 'false');
  });

  it('changes views and devices without losing the choice to stop animations', async () => {
    stubAppearance({});
    render(<LandingPage onSignIn={() => undefined} demo />);
    await userEvent.click(screen.getByRole('button', { name: 'Gallery' }));
    await userEvent.click(screen.getByRole('button', { name: 'Companion chat' }));
    expect(
      screen.getByRole('img', { name: 'Companion chat in the desktop workspace' }),
    ).toHaveAttribute('src', '/landing/pet.gif');
    await userEvent.click(screen.getByRole('button', { name: 'Mobile' }));
    expect(
      screen.getByRole('img', { name: 'Companion chat in the mobile workspace' }),
    ).toHaveAttribute('src', '/landing/pet-phone.gif');
    await userEvent.click(screen.getByRole('button', { name: 'Stop animation' }));
    await userEvent.click(screen.getByRole('button', { name: 'Chart' }));
    expect(screen.getByRole('button', { name: 'Chart' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('img', { name: 'Chart in the mobile workspace' })).toHaveAttribute(
      'src',
      '/landing/chart-phone-still.webp',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Workspace view' }),
      'Timeline',
    );
    expect(screen.getByRole('img', { name: 'Timeline in the mobile workspace' })).toHaveAttribute(
      'src',
      '/landing/view-timeline-phone.avif',
    );
    expect(screen.queryByRole('button', { name: 'Play animation' })).toBeNull();
  });

  it('offers every view in the phone picker and respects reduced motion until Play', async () => {
    stubAppearance({ phone: true, lessMotion: true });
    render(<LandingPage onSignIn={() => undefined} demo />);
    await userEvent.click(screen.getByRole('button', { name: 'Gallery' }));
    expect(screen.getByRole('button', { name: 'Mobile' })).toHaveAttribute('aria-pressed', 'true');
    const picker = screen.getByRole('combobox', { name: 'Workspace view' });
    await userEvent.selectOptions(picker, 'Write');
    const note = screen.getByRole('img', { name: 'Write in the mobile workspace' });
    expect(note).toHaveAttribute('src', '/landing/note-phone-still.webp');
    await userEvent.click(screen.getByRole('button', { name: 'Play animation' }));
    expect(note).toHaveAttribute('src', '/landing/note-phone.gif');
    await userEvent.selectOptions(picker, 'Habit tracker');
    expect(
      screen.getByRole('img', { name: 'Habit tracker in the mobile workspace' }),
    ).toHaveAttribute('src', '/landing/view-habits-phone.avif');
  });

  it('changes one project across board, table, chart and checklist, and remembers each sample separately', async () => {
    stubAppearance({});
    const user = userEvent.setup();
    render(<LandingPage onSignIn={() => undefined} demo />);
    const button = (name: string) => screen.getByRole('button', { name });
    await user.click(button('Board'));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Status for Prepare the press kit' }),
      'Done',
    );
    expect(screen.getByRole('checkbox', { name: 'Prepare the press kit' })).toBeChecked();
    await user.click(button('Table'));
    expect(screen.getByRole('combobox', { name: 'Status for Prepare the press kit' })).toHaveValue(
      'Done',
    );
    await user.click(button('Chart'));
    expect(screen.getByRole('img', { name: 'Done, 3 of 4' })).toBeVisible();
    await user.click(button('Plan a trip'));
    expect(screen.queryByRole('checkbox', { name: 'Prepare the press kit' })).toBeNull();
    await user.click(button('Launch a product'));
    expect(screen.getByRole('img', { name: 'Done, 3 of 4' })).toBeVisible();
  });
  it('keeps a review on its page and lets the visitor reassign the resulting task', async () => {
    stubAppearance({});
    const user = userEvent.setup();
    render(<LandingPage onSignIn={() => undefined} demo />);
    const click = async (name: string): Promise<void> =>
      user.click(screen.getByRole('button', { name }));
    await click('2 comments');
    await click('Ask Maya to review');
    await user.type(screen.getByRole('textbox', { name: 'Reply to Maya' }), 'Looks good');
    await click('Reply');
    await click('View assignment');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notes' }).value).toContain(
      'photo brief',
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Owner' }), 'Sam');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'Done');
    await click('Save task');
    expect(screen.getByText('Sam · Done')).toBeVisible();
    await click('Photo brief');
    await click('Team');
    expect(screen.queryByText('Looks good')).toBeNull();
    await click('Product launch');
    await click('4 comments');
    expect(screen.getByText('Looks good')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Review Product launch' })).toBeChecked();
  });

  it('adds simulated suggestions only on approval and undoes one batch', async () => {
    const user = userEvent.setup();
    render(<LandingPage onSignIn={() => undefined} demo={false} />);
    expect(screen.queryByRole('button', { name: 'Continue in demo' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Suggest tasks' }));
    await user.click(screen.getByRole('checkbox', { name: 'Include Invite the beta readers' }));
    const photograph = () =>
      screen.queryByRole('checkbox', { name: 'Photograph the first edition' });
    expect(photograph()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approve tasks' }));
    expect(photograph()).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Invite the beta readers' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(photograph()).toBeNull();
  });
});
