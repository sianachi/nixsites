import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from '../../../app';
import { apiBase } from '@nix/web-settings/settings/api/api-section';
import { stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';

describe('apiBase', () => {
  it('sends the local web app to Core for the token exchange', () => {
    expect(apiBase('http://localhost:5173')).toEqual({
      base: 'http://localhost:5014',
      localDev: true,
    });
    expect(apiBase('https://nixsites.com')).toEqual({
      base: 'https://nixsites.com',
      localDev: false,
    });
  });
});

describe('Settings > API', () => {
  beforeEach(() => {
    signedIn();
    stubCoreApi();
  });

  it('separates reading, appending and overwriting the entire note', async () => {
    renderAt(<App />, '/settings?tab=api');
    const section = await screen.findByRole('region', { name: 'API' });
    const path = '/api/v1/items/{itemId}/body';
    expect(within(section).getByText(`GET ${path}`).parentElement).toHaveTextContent(
      'reads the Markdown',
    );
    expect(within(section).getByText(`POST ${path}`).parentElement).toHaveTextContent(
      'appends new blocks',
    );
    expect(within(section).getByText(`PUT ${path}`).parentElement).toHaveTextContent(
      'overwrites every existing line',
    );
    expect(section).toHaveTextContent('empty Markdown string clears the note');
    expect(section).not.toHaveTextContent('no route');
    expect(within(section).getByRole('button', { name: 'Copy append JSON' })).toBeVisible();
    expect(within(section).getByRole('button', { name: 'Copy replacement JSON' })).toBeVisible();
  });

  it('shows the token exchange and a User-Agent', async () => {
    renderAt(<App />, '/settings?tab=api');
    const section = await screen.findByRole('region', { name: 'API' });
    const example = within(section).getByText(/curl -sS/);
    expect(example).toHaveTextContent('/public/v1/auth/token');
    expect(example).toHaveTextContent('nix-api-example/1.0');
    expect(example).toBeVisible();
    expect(within(section).getByText(/default Python and urllib user agents/)).toBeVisible();
    expect(within(section).getByRole('link', { name: 'Access tokens' })).toBeVisible();
    expect(within(section).getByRole('link', { name: 'Nix documentation' })).toHaveAttribute(
      'href',
      'https://nix.nixsites.com',
    );
  });
});
