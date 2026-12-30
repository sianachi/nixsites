import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ApprovalActions } from '../../../pets/approval/approval-frame';
import { PropertyValueList } from '../../../pets/approval/write-text';

it('distinguishes the selected event’s saved date from its proposed date', () => {
  const { rerender } = render(
    <PropertyValueList
      previousProperties={{ due: '2099-10-06' }}
      propertiesJson='{"due":"2099-10-09"}'
    />,
  );
  const row = within(screen.getByRole('group', { name: /^Due/ }));
  expect(row.getByRole('textbox', { name: 'Current' })).toHaveValue('2099-10-06');
  expect(row.getByRole('textbox', { name: 'After approval' })).toHaveValue('2099-10-09');
  for (const field of row.getAllByRole('textbox')) expect(field).toHaveAttribute('readonly');
  expect(screen.getAllByText('Review only')).toHaveLength(1);
  rerender(<PropertyValueList propertiesJson='{"due":"2099-10-10"}' />);
  expect(screen.queryByDisplayValue('2099-10-06')).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Property values' })).toBeInTheDocument();
});

it('keeps each change together and leaves unrelated and system fields out', () => {
  render(
    <PropertyValueList
      previousProperties={{
        points: 0,
        reminder: null,
        owner: 'Other row detail',
        $internal: 'hidden',
      }}
      propertiesJson='{"points":12,"reminder":"2099-10-08T09:00[Europe/London]"}'
    />,
  );
  const points = within(screen.getByRole('group', { name: /^Points/ }));
  const reminder = within(screen.getByRole('group', { name: /^Reminder/ }));
  expect(points.getByRole('textbox', { name: 'Current' })).toHaveValue('0');
  expect(points.getByRole('textbox', { name: 'After approval' })).toHaveValue('12');
  expect(reminder.getByRole('textbox', { name: 'Current' })).toHaveAccessibleDescription(
    'No value',
  );
  expect(reminder.getByRole('textbox', { name: 'After approval' })).toHaveValue(
    '2099-10-08T09:00[Europe/London]',
  );
  expect(screen.queryByDisplayValue('Other row detail')).toBeNull();
  expect(screen.queryByDisplayValue('hidden')).toBeNull();
});

it('offers decline next to update before the optional revision controls', async () => {
  const user = userEvent.setup();
  const approve = vi.fn(),
    decline = vi.fn();
  render(
    <ApprovalActions
      headingId="edit"
      approveLabel="Update properties"
      approveDisabled={false}
      onApprove={approve}
      onDecline={decline}
      onRequestChanges={vi.fn()}
      onEdit={vi.fn()}
      onUndo={undefined}
    />,
  );
  screen.getByRole('button', { name: 'Update properties' }).focus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Decline request' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(decline).toHaveBeenCalledOnce();
  expect(approve).not.toHaveBeenCalled();
});
