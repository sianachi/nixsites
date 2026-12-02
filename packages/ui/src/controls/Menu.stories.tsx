import { type Meta, type StoryObj } from '@storybook/react-vite';
import { Archive, KeyRound, LogOut, Plus, Settings, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';

import { focusRing } from '../primitives/interaction';
import { Input } from './Input';
import { Dialog } from './Dialog';
import { Menu, type MenuEntry } from './Menu';

/**
 * The menu-button pattern, and the two device concessions it makes: the panel flips above the
 * trigger and clamps inside the viewport rather than running off it, and below `sm` it becomes a
 * bottom sheet rather than a positioned box a thumb can barely reach.
 *
 * `WithConsumerLinkComponent` is the shape both migrated call sites use in practice - a mix of
 * link items opened through the caller's router and action items that run a handler - which is
 * why it, rather than the plain-action default, is the story most of the interaction tests read.
 */
const ITEMS: MenuEntry[] = [
  { kind: 'action', label: 'New workspace', icon: Plus, onSelect: fn() },
  { kind: 'action', label: 'Settings', icon: Settings, onSelect: fn() },
  { kind: 'separator' },
  { kind: 'action', label: 'Archive', icon: Archive, onSelect: fn() },
  { kind: 'action', label: 'Delete workspace', icon: Trash2, destructive: true, onSelect: fn() },
];

const meta = {
  title: 'Controls/Menu',
  component: Menu,
  args: {
    label: 'Workspace actions',
    items: ITEMS,
    children: (trigger) => (
      <button {...trigger} className={`border border-divider px-3 py-1.5 text-sm ${focusRing}`}>
        Actions
      </button>
    ),
  },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Menu>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Closed. A menu ships closed - opening it is the person's decision, not the page's. */
export const Default: Story = {};

/** Opened by a click: the panel, the separator, and the destructive item's bolder weight. */
export const Open: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByRole('menu', { name: 'Workspace actions' })).toBeInTheDocument();
    await expect(canvas.getByRole('menuitem', { name: 'Delete workspace' })).toBeInTheDocument();
  },
};

export const OverFloatingDialog: Story = {
  render: (args) => (
    <section
      role="dialog"
      aria-label="Conversation"
      className="fixed inset-4 z-40 overflow-hidden bg-background p-4"
    >
      <Menu {...args} />
    </section>
  ),
  play: async ({ canvasElement }) => {
    const document = canvasElement.ownerDocument;
    const canvas = within(document.body);
    const trigger = canvas.getByRole('button', { name: 'Actions' });
    await userEvent.click(trigger);
    const action = canvas.getByRole('menuitem', { name: 'New workspace' });
    const rect = action.getBoundingClientRect();
    await expect(
      action.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
      ),
    ).toBe(true);
    await expect(action).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await expect(trigger).toHaveFocus();
    await expect(canvas.getByRole('dialog', { name: 'Conversation' })).toBeVisible();
    await userEvent.click(trigger);
  },
};

export const OverFloatingDialogWithoutPopover: Story = {
  ...OverFloatingDialog,
  beforeEach: () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      value: undefined,
    });
    return () => {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, 'showPopover', descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    };
  },
};

function ModalMenu(args: Parameters<typeof Menu>[0]) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => {
          setOpen(true);
        }}
      >
        Open settings
      </button>
      <Dialog
        open={open}
        title="Item settings"
        onClose={() => {
          setOpen(false);
        }}
      >
        <Menu {...args} />
      </Dialog>
    </>
  );
}

export const InsideModal: Story = {
  render: (args) => <ModalMenu {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Open settings' }));
    const trigger = canvas.getByRole('button', { name: 'Actions' });
    await userEvent.click(trigger);
    const action = canvas.getByRole('menuitem', { name: 'New workspace' });
    await expect(action).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await expect(trigger).toHaveFocus();
    await expect(canvas.getByRole('dialog', { name: 'Item settings' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Close' }));
    await expect(canvas.queryByRole('dialog', { name: 'Item settings' })).not.toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: 'Open settings' })).toHaveFocus();
  },
};

/** ArrowDown from the trigger opens the menu onto its first item. */
export const OpenFromKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    canvas.getByRole('button', { name: 'Actions' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(canvas.getByRole('menuitem', { name: 'New workspace' })).toHaveFocus();
  },
};

export const UnavailableActions: Story = {
  args: { items: [{ label: 'Save', disabled: true, onSelect: fn() }] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByRole('menu', { name: 'Workspace actions' })).toHaveFocus();
  },
};

/** ArrowUp from the trigger opens onto the last item - the pattern's usual courtesy. */
export const OpenFromKeyboardArrowUp: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    canvas.getByRole('button', { name: 'Actions' }).focus();
    await userEvent.keyboard('{ArrowUp}');
    await expect(canvas.getByRole('menuitem', { name: 'Delete workspace' })).toHaveFocus();
  },
};

/** Arrow keys walk the list; Home and End jump to its ends. */
export const KeyboardNavigation: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    canvas.getByRole('button', { name: 'Actions' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    await expect(canvas.getByRole('menuitem', { name: 'Archive' })).toHaveFocus();
    await userEvent.keyboard('{End}');
    await expect(canvas.getByRole('menuitem', { name: 'Delete workspace' })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    await expect(canvas.getByRole('menuitem', { name: 'New workspace' })).toHaveFocus();
  },
};

/** Escape closes the menu and hands focus straight back to the trigger. */
export const EscapeReturnsFocus: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole('button', { name: 'Actions' });
    trigger.focus();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Escape}');
    await expect(canvas.queryByRole('menu')).not.toBeInTheDocument();
    await expect(trigger).toHaveFocus();
  },
};

/** A click outside the trigger and the panel closes it without acting on anything. */
export const ClosesOnOutsideClick: Story = {
  render: (args) => (
    <div>
      <Menu {...args} />
      <p>Outside the menu.</p>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await userEvent.click(canvas.getByText('Outside the menu.'));
    await expect(canvas.queryByRole('menu')).not.toBeInTheDocument();
  },
};

/** A destination outside the application opens in a new tab and says so, visibly and aloud. */
export const WithExternalLink: Story = {
  args: {
    items: [
      { kind: 'link', label: 'Settings', icon: Settings, href: '/w/1/settings' },
      {
        kind: 'link',
        label: 'Password and security',
        icon: KeyRound,
        href: 'https://sso.example.test/ui/console/users/me?id=security',
        external: true,
      },
      { kind: 'action', label: 'Sign out', icon: LogOut, onSelect: fn() },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    const external = canvas.getByRole('menuitem', {
      name: 'Password and security (opens in a new tab)',
    });
    await expect(external).toHaveAttribute('target', '_blank');
    await expect(external).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(canvas.getByRole('menuitem', { name: 'Settings' })).not.toHaveAttribute('target');
  },
};

/** The consumer's own link component - the seam `Nav.tsx`'s `renderLink` uses for the same reason. */
export const WithConsumerLinkComponent: Story = {
  args: {
    items: [
      {
        kind: 'link',
        label: 'Settings',
        icon: Settings,
        href: '/w/1/settings',
        onSelect: fn(),
      },
      { kind: 'separator' },
      { kind: 'action', label: 'Sign out', icon: LogOut, destructive: true, onSelect: fn() },
    ],
    renderLink: ({ href, children, ...rest }) => (
      <a data-router-to={href} href={href} {...rest}>
        {children}
      </a>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByRole('menuitem', { name: 'Settings' })).toHaveAttribute(
      'data-router-to',
      '/w/1/settings',
    );
  },
};

/**
 * A `content` entry - an account header, here - alongside real items. It draws exactly as given
 * and sits outside arrow-key navigation, the shape the profile menu uses for its identity block
 * and appearance switcher.
 */
export const WithContentEntry: Story = {
  args: {
    items: [
      {
        kind: 'content',
        content: (
          <div className="border-b border-divider px-3 py-2 text-sm">
            <p className="font-semibold">Ada Lovelace</p>
            <p className="text-muted">ada@example.test</p>
          </div>
        ),
      },
      { kind: 'action', label: 'Sign out', icon: LogOut, onSelect: fn() },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByText('Ada Lovelace')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Sign out' })).toBeVisible();
  },
};

export const MixedContentKeyboard: Story = {
  args: {
    label: 'Account',
    items: [
      {
        kind: 'content',
        content: (
          <div className="p-3">
            <Input aria-label="Appearance" />
          </div>
        ),
      },
      { kind: 'action', label: 'Settings', onSelect: fn() },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByRole('button', { name: 'Settings' })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(canvas.getByRole('textbox', { name: 'Appearance' })).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Settings' })).toHaveFocus();
    await expect(canvas.getByRole('dialog', { name: 'Account' })).toBeVisible();
  },
};

export const ContentLinksKeyboard: Story = {
  args: {
    label: 'Workspaces',
    items: [
      {
        kind: 'content',
        content: (
          <div className="flex flex-col gap-2 p-3">
            <a href="#first" className={focusRing}>
              First workspace
            </a>
            <a href="#second" className={focusRing}>
              Second workspace
            </a>
          </div>
        ),
      },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByRole('link', { name: 'First workspace' })).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole('link', { name: 'Second workspace' })).toHaveFocus();
    await expect(canvas.getByRole('dialog', { name: 'Workspaces' })).toBeInTheDocument();
  },
};

/** Disabled items are skipped by arrow-key navigation and cannot be selected. */
export const WithDisabledItem: Story = {
  args: {
    items: [
      { kind: 'action', label: 'New workspace', icon: Plus, onSelect: fn() },
      { kind: 'action', label: 'Settings', icon: Settings, disabled: true, onSelect: fn() },
      { kind: 'action', label: 'Archive', icon: Archive, onSelect: fn() },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    canvas.getByRole('button', { name: 'Actions' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{ArrowDown}');
    await expect(canvas.getByRole('menuitem', { name: 'Archive' })).toHaveFocus();
  },
};

/** Checkable items: a toggle and an exclusive pair, with their state in `aria-checked`. */
export const WithCheckableItems: Story = {
  args: {
    items: [
      { label: 'Apply without asking', role: 'menuitemcheckbox', checked: true, onSelect: fn() },
      { kind: 'separator' },
      { label: 'Read only', role: 'menuitemradio', checked: true, onSelect: fn() },
      { label: 'Can edit', role: 'menuitemradio', checked: false, onSelect: fn() },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(
      canvas.getByRole('menuitemcheckbox', { name: 'Apply without asking' }),
    ).toBeChecked();
    await expect(canvas.getByRole('menuitemradio', { name: 'Can edit' })).not.toBeChecked();
  },
};

/**
 * Below `sm`, the panel drops the anchored position and becomes a full-width bottom sheet, and
 * every item is 44px tall under `pointer-coarse:` - the same `--control-lg` step `Button.tsx`
 * reaches for a touch target.
 */
export const MobileBottomSheet: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Actions' }));
    await expect(canvas.getByRole('menu', { name: 'Workspace actions' })).toBeVisible();
  },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
};

export const LongPhoneMenu: Story = {
  globals: { viewport: { value: 'mobile1' } },
  args: {
    items: [
      { label: 'Notifications', onSelect: fn() },
      { kind: 'separator' },
      ...[
        'Homebase',
        'My Day',
        'Daily notes',
        'Calendar',
        'Habits',
        'Graph',
        'Bookmarks',
        'Templates',
        'Workspaces',
        'Attachments',
        'Trash',
        'Import',
        'Settings',
      ].map((label) => ({ label, onSelect: fn() })),
      { kind: 'separator' },
      { label: 'New smart list', onSelect: fn() },
      { kind: 'separator' },
      { label: 'Enter Zen mode', onSelect: fn() },
    ],
  },
  play: async ({ canvasElement }) => {
    const document = canvasElement.ownerDocument;
    const canvas = within(document.body);
    const trigger = canvas.getByRole('button', { name: 'Actions' });
    await userEvent.click(trigger);
    const panel = canvas.getByRole('menu', { name: 'Workspace actions' });
    const settings = within(panel).getByRole('menuitem', { name: 'Settings' });
    await waitFor(() => expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight));
    panel.scrollTop += settings.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    await waitFor(async () => {
      const { left, width, top, bottom, height } = settings.getBoundingClientRect();
      await expect(height).toBeGreaterThanOrEqual(44);
      for (const y of [top + 1, bottom - 1]) {
        await expect(settings.contains(document.elementFromPoint(left + width / 2, y))).toBe(true);
      }
    });
    await userEvent.click(settings);
    await expect(panel).not.toBeInTheDocument();

    await userEvent.click(trigger);
    await userEvent.keyboard('{End}');
    await expect(canvas.getByRole('menuitem', { name: 'Enter Zen mode' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await expect(trigger).toHaveFocus();
  },
};

/** The panel on ink: same hairline frame, same shadow, no colour anywhere that does not cross the ramp. */
export const DarkGround: Story = {
  globals: { ground: 'dark' },
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement.ownerDocument.body).getByRole('button', { name: 'Actions' }),
    );
  },
};
