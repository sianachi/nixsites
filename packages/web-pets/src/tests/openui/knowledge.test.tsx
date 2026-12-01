import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const workspace = '11111111-1111-4111-8111-111111111111';
const note = '22222222-2222-4222-8222-222222222222';
const client = { query: vi.fn(), execute: vi.fn(), invalidate: vi.fn() };
const run = vi.fn();

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => client,
  useOptionalApiClient: () => client,
}));
vi.mock('@nix/companion', () => ({
  runWorkspaceTool: run,
  createCompanionBodies: () => ({}),
  defaultClock: () => ({}),
  defaultIds: () => ({}),
}));

const { default: OpenUiBlock } = await import('../../openui/openui-block');

function block(source: string) {
  return render(
    <MemoryRouter>
      <OpenUiBlock source={source} workspaceIds={[workspace]} fallback={<pre>fallback</pre>} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('a sourced report', () => {
  it('links a cited item through the normal item route and drops malformed ids', async () => {
    block(
      `root = Claim("Launch slipped.", [{id: "${note}", title: "Weekly sync"}, {id: "not-an-id", title: "Invented"}, {id: "${note}/../x", title: "Traversal"}])`,
    );
    expect(await screen.findByText('Launch slipped.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly sync' })).toHaveAttribute(
      'href',
      `/w/${workspace}?item=${note}`,
    );
    expect(screen.queryByText('Invented')).not.toBeInTheDocument();
    expect(screen.queryByText('Traversal')).not.toBeInTheDocument();
  });

  it('shows a claim with no sources as plain text', async () => {
    block('root = Claim("My own conclusion.")');
    expect(await screen.findByText('My own conclusion.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Sources' })).not.toBeInTheDocument();
  });
});

describe('a decision table', () => {
  const program = `root = DecisionTable("Hosting", ["Own", "Managed"], [{label: "Cost", weight: 3}, {label: "Effort", weight: 2}, {label: "Backups"}], [[4, 2], [2, 5], [false, true]], {option: "Managed", reason: "Less effort wins."})`;

  it('has table semantics, weighted scores, Yes/No cells and a recommendation', async () => {
    block(program);
    expect(await screen.findByRole('table', { name: 'Hosting' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Managed (recommended)' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Cost (weight 3)' })).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    // Own: 3*4 + 2*2 = 16; Managed: 3*2 + 2*5 = 16 + 0 (no weight on Backups).
    expect(screen.getByRole('row', { name: /Weighted score/ })).toHaveTextContent('1616');
    expect(screen.getByRole('region', { name: 'Recommendation' })).toHaveTextContent(
      'Less effort wins.',
    );
  });

  it('adds no score row without weights', async () => {
    block('root = DecisionTable("Plain", ["A", "B"], [{label: "Fit"}], [["good", "poor"]])');
    expect(await screen.findByText('good')).toBeInTheDocument();
    expect(screen.queryByText('Weighted score')).not.toBeInTheDocument();
  });
});

describe('a live tracker', () => {
  const program = `root = Stack([tasks_table])
tasks = Query("list_items", {parentId: "${note}"}, {items: []})
tasks_table = LiveTracker("Open tasks", [{label: "Task", key: "title"}, {label: "Due", key: "dueDate"}], tasks.items, Action([@Run(tasks)]))`;
  const rows = (title: string) =>
    JSON.stringify({ items: [{ id: note, title, type: 'task', dueDate: '2026-12-01' }] });

  it('reads on open, reads again on Refresh, and shows when it updated', async () => {
    run
      .mockResolvedValueOnce({ text: rows('Ship it') })
      .mockResolvedValueOnce({ text: rows('Ship it now') });
    block(program);
    expect(await screen.findByRole('link', { name: 'Ship it' })).toBeInTheDocument();
    expect(await screen.findByText(/^Updated /)).toBeInTheDocument();
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('link', { name: 'Ship it now' })).toBeInTheDocument();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('shows an empty state, and still offers Refresh after a failed read', async () => {
    run.mockRejectedValue(new Error('denied'));
    block(program);
    expect(await screen.findByText('Nothing matches right now.')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    });
  });
});

describe('a newer program', () => {
  it('draws a component this version lacks as nothing, not as raw JSON', async () => {
    block('root = Stack([Text("Before"), Timeline("future"), Text("After")])');
    expect(await screen.findByText('After')).toBeInTheDocument();
    expect(screen.queryByText(/Timeline|\{/)).not.toBeInTheDocument();
  });
});
