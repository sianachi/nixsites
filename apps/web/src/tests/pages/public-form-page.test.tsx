import { createNixClient } from '@nix/api-client';
import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import type { PublicForm } from '../../pages/public-form-api';
import { PublicFormPage } from '../../pages/public-form-page';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { setZenMode } from '@nix/web-foundation/lib/zen-mode';
import { renderAt } from '@nix/web-editor/testing/render-with-router';

const FORM: PublicForm = {
  name: 'Daily check in',
  form: {
    pages: [
      {
        id: 'first',
        title: 'Your response',
        description: null,
        visibleWhen: [],
        blocks: [
          {
            id: 'answer',
            kind: 'field',
            text: 'How was today?',
            help: null,
            required: true,
            identityRole: null,
            visibleWhen: [],
          },
        ],
      },
    ],
    confirmationTitle: 'Response received',
    confirmationMessage: 'Thanks for checking in.',
  },
  fields: [{ blockId: 'answer', type: 'text', options: [] }],
};

function renderForm(
  submit: () => Promise<Response>,
  definition: PublicForm = FORM,
): ReturnType<typeof renderAt> {
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? submit()
        : Promise.resolve(
            new Response(JSON.stringify(definition), {
              headers: { 'content-type': 'application/json' },
            }),
          ),
    ),
  );
  const client = createNixClient({
    baseUrl: 'http://localhost',
    tokens: {
      getAccessToken: () => Promise.resolve(null),
      refreshAccessToken: () => Promise.resolve(null),
    },
  });
  return renderAt(
    <ApiClientOverrideProvider client={client}>
      <Routes>
        <Route path="/forms/:token" element={<PublicFormPage />} />
      </Routes>
    </ApiClientOverrideProvider>,
    '/forms/public-token',
  );
}

async function fillAnswer(): Promise<void> {
  const user = userEvent.setup();
  const answer = await screen.findByRole('textbox', { name: 'How was today?' });
  await user.type(answer, 'A good day');
  fireEvent.blur(answer);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useSessionStore.getState().signedOut();
  setZenMode(false);
});

describe('public form responses', () => {
  it('keeps answers and submission controls when entering and leaving Zen', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const user = userEvent.setup();
    renderForm(submit);
    await fillAnswer();
    await user.click(screen.getByRole('button', { name: 'Enter Zen' }));
    expect(screen.getByRole('button', { name: 'Exit Zen' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('form', { name: 'Daily check in' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your response' })).toHaveClass('sr-only');
    expect(screen.getByRole('textbox', { name: 'How was today?' })).toHaveValue('A good day');
    expect(screen.getByRole('button', { name: 'Send response' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Exit Zen' }));
    expect(screen.getByRole('heading', { name: 'Your response' })).not.toHaveClass('sr-only');
    expect(screen.getByRole('textbox', { name: 'How was today?' })).toHaveValue('A good day');
    expect(submit).not.toHaveBeenCalled();
  });

  it('does not submit an invalid URL despite custom required-field validation', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const user = userEvent.setup();
    renderForm(submit, { ...FORM, fields: [{ blockId: 'answer', type: 'url', options: [] }] });
    const answer = await screen.findByRole('textbox', { name: 'How was today?' });
    await user.type(answer, 'invalid address');
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(answer).toBeInvalid();
    expect(answer).toHaveFocus();
    expect(submit).not.toHaveBeenCalled();
  });

  it('announces required errors and focuses the missing answer', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const user = userEvent.setup();
    renderForm(submit);
    const answer = await screen.findByRole('textbox', { name: 'How was today?' });
    expect(answer).toBeRequired();
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(screen.getByText('This answer is required.')).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(answer).toHaveFocus();
    });
    expect(submit).not.toHaveBeenCalled();

    await fillAnswer();
    expect(screen.queryByText('This answer is required.')).not.toBeInTheDocument();
  });

  it('preserves answers after a failed submission and retries', async () => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'unavailable', detail: 'Connection interrupted' }), {
          status: 503,
          headers: { 'content-type': 'application/problem+json' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const user = userEvent.setup();
    renderForm(submit);
    await fillAnswer();
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(await screen.findByText('Connection interrupted')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'How was today?' })).toHaveValue('A good day');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Response received' })).toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.getByText('What you sent')).toBeInTheDocument();
    expect(screen.getByText('A good day')).toBeInTheDocument();
    expect(sessionStorage.getItem('nix.public-form.public-token')).toBeNull();
  });

  it('sends only once when a respondent taps again while waiting', async () => {
    const pending: { finish?: (response: Response) => void } = {};
    const submit = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          pending.finish = resolve;
        }),
    );
    renderForm(submit);
    await fillAnswer();
    const form = screen.getByRole('form', { name: 'Daily check in' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    await vi.waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });
    pending.finish?.(new Response(null, { status: 204 }));
    expect(await screen.findByRole('heading', { name: 'Response received' })).toBeInTheDocument();
  });

  it('reports tab-only answers until an actual storage retry succeeds', async () => {
    const submit = vi.fn();
    const user = userEvent.setup();
    renderForm(submit);
    await screen.findByRole('textbox', { name: 'How was today?' });
    const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Blocked');
    });
    try {
      await fillAnswer();
      expect(await screen.findByText(/only in this tab/)).toBeVisible();
      expect(screen.queryByText(/Draft saved/)).toBeNull();
    } finally {
      failure.mockRestore();
    }
    await user.click(screen.getByRole('button', { name: 'Retry saving draft' }));
    expect(await screen.findByText(/Draft saved in this tab/)).toBeVisible();
    expect(sessionStorage.getItem('nix.public-form.public-token')).toContain('A good day');
    expect(submit).not.toHaveBeenCalled();
  });

  it('withdraws the saved notice while a newer answer is still in the field', async () => {
    const user = userEvent.setup();
    renderForm(vi.fn());
    await fillAnswer();
    expect(await screen.findByText(/Draft saved in this tab/)).toBeVisible();
    const answer = screen.getByRole('textbox', { name: 'How was today?' });
    await user.type(answer, ' so far');
    expect(answer).toHaveValue('A good day so far');
    expect(screen.queryByText(/Draft saved/)).toBeNull();
    expect(screen.getByText(/Leave the field/)).toBeVisible();
    await user.tab();
    expect(await screen.findByText(/Draft saved in this tab/)).toBeVisible();
    expect(sessionStorage.getItem('nix.public-form.public-token')).toContain('A good day so far');
  });

  it('keeps Yes, No and unanswered distinct in review, submission and receipt', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const user = userEvent.setup();
    const first = FORM.form.pages[0];
    if (!first?.blocks[0]) throw new Error('Missing the sample question.');
    const question = first.blocks[0];
    const fields = ['yes', 'no', 'empty'];
    const second = {
      ...first,
      id: 'second',
      title: 'Choices',
      blocks: fields.map((id) => ({
        ...question,
        id,
        text: 'Choose ' + id,
        required: false,
      })),
    };
    renderForm(submit, {
      ...FORM,
      form: { ...FORM.form, pages: [first, second] },
      fields: [
        ...FORM.fields,
        ...fields.map((blockId) => ({ blockId, type: 'checkbox', options: [] })),
      ],
    });
    await fillAnswer();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('checkbox', { name: 'Choose yes' }));
    const no = screen.getByRole('checkbox', { name: 'Choose no' });
    await user.click(no);
    await user.click(no);
    await user.click(screen.getByRole('button', { name: 'Review answers' }));
    const check = () => {
      for (const label of ['Yes', 'No', 'Unanswered'])
        expect(screen.getByText(label)).toBeVisible();
    };
    check();
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    await screen.findByRole('heading', { name: 'Response received' });
    check();
    const sent = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1];
    if (typeof sent?.body !== 'string') throw new Error('Missing the submitted response.');
    const response = JSON.parse(sent.body) as { answers: Record<string, unknown> };
    expect(response.answers).toEqual({ answer: 'A good day', yes: true, no: false });
  });

  it('never reopens a legacy anonymous draft from device storage', async () => {
    const key = 'nix.public-form.public-token';
    const legacy = JSON.stringify({ answers: { answer: 'Someone else' }, page: 0 });
    localStorage.setItem(key, legacy);
    renderForm(vi.fn());
    expect(await screen.findByRole('textbox', { name: 'How was today?' })).toHaveValue('');
    await fillAnswer();
    expect(sessionStorage.getItem(key)).toContain('A good day');
    expect(localStorage.getItem(key)).toBe(legacy);
  });

  it('waits for the session and replaces the open response when the account changes', async () => {
    const session = useSessionStore.getState();
    sessionStorage.setItem(
      'nix.public-form.public-token',
      JSON.stringify({ answers: { answer: 'Earlier visitor' }, page: 0 }),
    );
    session.signInStarted();
    renderForm(vi.fn());
    expect(screen.queryByRole('textbox')).toBeNull();
    const first = { subject: 'one', name: 'One', email: null };
    act(() => {
      session.signInSucceeded(first);
    });
    expect(await screen.findByRole('textbox', { name: 'How was today?' })).toHaveValue('');
    await fillAnswer();
    expect(await screen.findByText(/Draft saved on this device/)).toBeVisible();
    act(() => {
      session.signInSucceeded({ ...first, subject: 'two' });
    });
    expect(await screen.findByRole('textbox', { name: 'How was today?' })).toHaveValue('');
    act(() => {
      session.signInSucceeded(first);
    });
    expect(await screen.findByRole('textbox', { name: 'How was today?' })).toHaveValue(
      'A good day',
    );
  });

  it('keeps anonymous answers in this tab and restores only known fields', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const { unmount } = renderForm(submit);
    await fillAnswer();
    const stored = JSON.parse(sessionStorage.getItem('nix.public-form.public-token') ?? 'null') as {
      answers: Record<string, unknown>;
    };
    expect(stored.answers).toEqual({ answer: 'A good day' });
    unmount();

    sessionStorage.setItem(
      'nix.public-form.public-token',
      JSON.stringify({ answers: { answer: 'Restored', other: 'x' }, page: 0 }),
    );
    renderForm(submit);
    expect(await screen.findByRole('textbox', { name: 'How was today?' })).toHaveValue('Restored');
    expect(screen.getByText('We kept your earlier answers in this tab.')).toBeInTheDocument();
  });

  it('lists missing answers with a link that focuses the field', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const user = userEvent.setup();
    renderForm(submit);
    await screen.findByRole('textbox', { name: 'How was today?' });
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(screen.getByText('1 answer needs your attention')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'How was today?: This answer is required.' }),
    );
    expect(screen.getByRole('textbox', { name: 'How was today?' })).toHaveFocus();
  });

  it('ends a multi-page form on a review with Edit before sending', async () => {
    const submit = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const user = userEvent.setup();
    const second = {
      ...FORM.form.pages[0],
      id: 'second',
      title: 'More',
      blocks: [
        { ...FORM.form.pages[0]?.blocks[0], id: 'extra', text: 'Anything else?', required: false },
      ],
    };
    renderForm(submit, {
      ...FORM,
      form: { ...FORM.form, pages: [FORM.form.pages[0], second] },
      fields: [...FORM.fields, { blockId: 'extra', type: 'text', options: [] }],
    } as PublicForm);
    await fillAnswer();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Review answers' }));
    expect(screen.getByText(/Step 3 of 3/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review your answers' })).toBeInTheDocument();
    expect(screen.getByText('A good day')).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Edit Your response' }));
    await user.click(screen.getByRole('button', { name: 'Back to review' }));
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(await screen.findByRole('heading', { name: 'Response received' })).toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
