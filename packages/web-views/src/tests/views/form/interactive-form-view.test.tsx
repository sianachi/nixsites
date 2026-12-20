import { fireEvent, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UndoProvider, useUndo } from '@nix/ui';

import { InteractiveFormView } from '../../../form/interactive-form-view';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView } from '@nix/web-collections/testing/view-fixture';

const interactiveForm = {
  pages: [
    {
      id: 'start',
      title: 'Check in',
      description: null,
      visibleWhen: [],
      blocks: [
        {
          id: 'mood',
          kind: 'field',
          propertyKey: 'mood',
          text: 'Mood',
          help: null,
          required: true,
          identityRole: null,
          visibleWhen: [],
        },
      ],
    },
    {
      id: 'detail-page',
      title: 'Tell us more',
      description: null,
      visibleWhen: [{ fieldBlockId: 'mood', operator: 'equals', value: 'Low' }],
      blocks: [
        {
          id: 'detail',
          kind: 'field',
          propertyKey: 'detail',
          text: 'What happened?',
          help: null,
          required: true,
          identityRole: null,
          visibleWhen: [],
        },
      ],
    },
  ],
  titleMode: 'field',
  titleFieldBlockId: 'mood',
  confirmationTitle: 'Recorded',
  confirmationMessage: 'Thanks for checking in.',
};

function UndoNow(): ReactNode {
  const undo = useUndo();
  return (
    <button
      type="button"
      onClick={() => {
        void undo.undoLatest();
      }}
    >
      Undo now
    </button>
  );
}

function renderForm(
  create: (title: string, properties?: Record<string, unknown>) => Promise<string | null>,
  mode: string | null = null,
): ReturnType<typeof renderAt> {
  return renderAt(
    <UndoProvider>
      <UndoNow />
      <InteractiveFormView
        container={aContainer({
          schema: {
            properties: [
              {
                key: 'mood',
                label: 'Mood',
                type: 'select',
                options: ['Good', 'Low'],
                required: false,
              },
              { key: 'detail', label: 'Detail', type: 'text', options: [], required: false },
              {
                key: 'detail_length',
                label: 'Detail length',
                type: 'formula',
                expression: 'LEN([detail])',
                options: [],
                required: false,
              },
            ],
            declared: [],
            inherit: true,
          },
          create,
        })}
        view={aView({ kind: 'interactive_form', interactiveForm, mode })}
        onOpen={vi.fn()}
      />
    </UndoProvider>,
  );
}

afterEach(() => {
  sessionStorage.clear();
});

describe('interactive forms', () => {
  it('calculates only answers still visible after a conditional page is hidden', async () => {
    const create = vi.fn(() => Promise.resolve(null));
    const user = userEvent.setup();
    renderForm(create, 'temporary');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Low');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), 'Busy');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Good');
    await user.click(screen.getByRole('button', { name: 'Show results' }));
    expect(screen.getByLabelText('Detail length')).toHaveTextContent('0');
    expect(create).not.toHaveBeenCalled();
  });
  it('keeps a temporary response in memory and lets the person edit or explicitly save it', async () => {
    const create = vi.fn(() => Promise.resolve(null));
    const user = userEvent.setup();
    renderForm(create, 'temporary');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Good');
    await user.click(screen.getByRole('button', { name: 'Show results' }));
    expect(screen.getByRole('heading', { name: 'Results ready' })).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Edit answers' }));
    expect(screen.getByRole('combobox', { name: 'Mood' })).toHaveValue('Good');
    await user.click(screen.getByRole('checkbox', { name: 'Save this response' }));
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('Good', { mood: 'Good' });
  });
  it('steps page by page, ends on a review with Edit, and creates schema-backed properties', async () => {
    const create = vi.fn(() => Promise.resolve(null));
    const user = userEvent.setup();
    renderForm(create);

    expect(screen.getByRole('combobox', { name: 'Mood' })).toBeRequired();
    expect(screen.getByText('0 of 1 required answered')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Low');
    expect(screen.queryByRole('heading', { name: 'Tell us more' })).not.toBeInTheDocument();
    expect(screen.getByText('1 of 2 required answered')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { name: 'Tell us more' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review answers' }));
    expect(screen.getByText('This answer is required.')).toBeInTheDocument();
    expect(screen.getByText(/still empty: What happened\?/)).toBeInTheDocument();

    const detail = screen.getByRole('textbox', { name: 'What happened?' });
    await vi.waitFor(() => {
      expect(detail).toHaveFocus();
    });
    await user.type(detail, 'A difficult morning');
    fireEvent.blur(detail);
    // Answering the last missing field clears the stale alert.
    expect(screen.queryByText(/still empty/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review answers' }));
    expect(screen.getByRole('heading', { name: 'Review your answers' })).toBeInTheDocument();
    expect(screen.getByText('A difficult morning')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Edit Check in' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Low');
    await user.click(screen.getByRole('button', { name: 'Back to review' }));
    await user.click(screen.getByRole('button', { name: 'Send response' }));

    expect(await screen.findByText('Recorded')).toBeInTheDocument();
    expect(create).toHaveBeenCalledWith('Low', { mood: 'Low', detail: 'A difficult morning' });
  });

  it('clears answers, undoes the clear without dropping later answers, and restores a draft', async () => {
    const user = userEvent.setup();
    const { unmount } = renderForm(vi.fn(() => Promise.resolve(null)));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Low');
    await user.click(screen.getByRole('button', { name: 'Clear answers' }));
    expect(screen.getByRole('combobox', { name: 'Mood' })).toHaveValue('');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Good');
    await user.click(screen.getByRole('button', { name: 'Undo now' }));
    expect(screen.getByRole('combobox', { name: 'Mood' })).toHaveValue('Good');
    unmount();
    renderForm(vi.fn(() => Promise.resolve(null)));
    expect(screen.getByRole('combobox', { name: 'Mood' })).toHaveValue('Good');
    expect(screen.getByText(/Draft restored/)).toBeInTheDocument();
  });

  it('does not send two responses when Send response is tapped twice before the first answer returns', async () => {
    const resolvers: ((value: string | null) => void)[] = [];
    const create = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const user = userEvent.setup();
    renderForm(create);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Good');

    const button = screen.getByRole('button', { name: 'Send response' });
    // Both taps land before `container.create` has any chance to answer - exactly the double-tap
    // this guards against. `aria-disabled` alone does not stop a second click from reaching the
    // handler, so the guard inside `finish` is what has to hold.
    fireEvent.click(button);
    fireEvent.click(button);

    expect(create).toHaveBeenCalledTimes(1);

    resolvers[0]?.(null);
    expect(await screen.findByText('Recorded')).toBeInTheDocument();
  });

  it('does not require or submit fields hidden by conditions', async () => {
    const create = vi.fn(() => Promise.resolve(null));
    const user = userEvent.setup();
    renderForm(create);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Good');
    await user.click(screen.getByRole('button', { name: 'Send response' }));

    expect(create).toHaveBeenCalledWith('Good', { mood: 'Good' });
  });

  it('keeps answers and allows another attempt after the connection fails', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(null);
    const user = userEvent.setup();
    renderForm(create);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Mood' }), 'Good');
    await user.click(screen.getByRole('button', { name: 'Send response' }));

    expect(await screen.findByText(/Check the connection and try again/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Mood' })).toHaveValue('Good');
    expect(screen.getByRole('button', { name: 'Send response' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Send response' }));
    expect(await screen.findByText('Recorded')).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(2);
  });
});
