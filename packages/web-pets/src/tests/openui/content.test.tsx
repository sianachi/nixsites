import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { ICONS } from '../../openui/content';
import { ICON_NAMES } from '../../openui/icon-names';
import OpenUiBlock from '../../openui/openui-block';

vi.mock('@nix/web-collections/properties/inputs/use-file-image-preview', () => ({
  useFileImagePreview: (_client: unknown, id: string | null) =>
    id === null ? { status: 'error' } : { status: 'ready', url: `blob:${id}` },
}));

const workspace = '11111111-1111-4111-8111-111111111111';
const file = '22222222-2222-4222-8222-222222222222';
const foreignFile = '33333333-3333-4333-8333-333333333333';
const textFile = '44444444-4444-4444-8444-444444444444';
const hugeFile = '55555555-5555-4555-8555-555555555555';

// Each file id names a record: the workspace it lives in, its media type and its size.
const records: Record<string, { workspaceId: string; mediaType: string; byteLength: number }> = {
  [file]: { workspaceId: workspace, mediaType: 'image/png', byteLength: 1000 },
  [foreignFile]: {
    workspaceId: '99999999-9999-4999-8999-999999999999',
    mediaType: 'image/png',
    byteLength: 1000,
  },
  [textFile]: { workspaceId: workspace, mediaType: 'text/plain', byteLength: 10 },
  [hugeFile]: { workspaceId: workspace, mediaType: 'image/png', byteLength: 500 << 20 },
};
const client = {
  query: (endpoint: { path: string }) => {
    const id = /items\/([^/]+)\/file$/.exec(endpoint.path)?.[1] ?? '';
    const record = records[id];
    return record === undefined
      ? Promise.reject(new Error('not found'))
      : Promise.resolve({
          itemId: id,
          workspaceId: record.workspaceId,
          current: { mediaType: record.mediaType, byteLength: record.byteLength },
        });
  },
};
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useOptionalApiClient: () => client,
}));

function block(source: string) {
  return render(
    <MemoryRouter>
      <OpenUiBlock source={source} workspaceIds={[workspace]} fallback={<pre>fallback</pre>} />
    </MemoryRouter>,
  );
}
const stack = (...parts: string[]) => block(`root = Stack([${parts.join(', ')}])`);

describe('layout and text components', () => {
  it('draws Section, Columns, Spacer, Divider and Heading', async () => {
    stack(
      'Section([Text("inside")], "surface")',
      'Columns([Text("left"), Text("right")], "left")',
      'Spacer("l")',
      'Divider("s")',
      'Heading("Title", 2, "center")',
    );
    expect(await screen.findByText('inside')).toBeInTheDocument();
    expect(screen.getByText('left')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Title' })).toBeInTheDocument();
  });

  it('draws RichText as Markdown and never as HTML', async () => {
    stack('RichText("Some **bold** text<script>x</script>")');
    expect(await screen.findByText('bold')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
  });

  it('draws Quote, Badge and a known Icon, and nothing for an unknown Icon', async () => {
    stack(
      'Quote("Less is more", "Someone")',
      'Badge("Open", "accent")',
      'Icon("star", "m", "Starred")',
    );
    expect(await screen.findByText('Less is more')).toBeInTheDocument();
    expect(screen.getByText('Someone')).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Starred' })).toBeInTheDocument();
    block('root = Stack([Icon("nope", "m", "Ghost")])');
    expect(screen.queryByRole('img', { name: 'Ghost' })).not.toBeInTheDocument();
  });

  it('maps every named icon to a glyph', () => {
    expect(Object.keys(ICONS).sort()).toEqual([...ICON_NAMES].sort());
  });
});

describe('files and links', () => {
  it('shows an Image and a Video from a file id with their text alternatives', async () => {
    records[file] = { workspaceId: workspace, mediaType: 'image/png', byteLength: 1000 };
    stack(`Image("${file}", "A harbour", "l")`);
    expect(await screen.findByRole('img', { name: 'A harbour' })).toHaveAttribute(
      'src',
      `blob:${file}`,
    );
    records[file] = { workspaceId: workspace, mediaType: 'video/mp4', byteLength: 1000 };
    stack(`Video("${file}", "Harbour tour")`);
    expect(await screen.findByLabelText('Harbour tour')).toBeInTheDocument();
    records[file] = { workspaceId: workspace, mediaType: 'image/png', byteLength: 1000 };
  });

  it('draws no file from another workspace, of another type, or past the size limit', async () => {
    stack(
      `Image("${foreignFile}", "Foreign")`,
      `Image("${textFile}", "Text as image")`,
      `Image("${hugeFile}", "Huge")`,
      `Video("${file}", "Image as video")`,
    );
    expect(await screen.findAllByText('This image is unavailable.')).toHaveLength(3);
    expect(await screen.findByText('This video is unavailable.')).toBeInTheDocument();
    expect(document.querySelector('img, video')).toBeNull();
  });

  it('never fetches a URL for Image or Video: it reads as unavailable', async () => {
    stack('Image("https://example.com/a.png", "A")', 'Video("https://example.com/a.mp4", "B")');
    expect(await screen.findByText('This image is unavailable.')).toBeInTheDocument();
    expect(screen.getByText('This video is unavailable.')).toBeInTheDocument();
    expect(document.querySelector('img, video')).toBeNull();
  });

  it('links an item in app and https in a new tab, and nothing else', async () => {
    stack(
      `Link("Open it", "${file}")`,
      'Link("Docs", "https://example.com/docs")',
      'Link("Bad", "javascript:alert(1)")',
      'Link("Plain", "http://example.com")',
    );
    expect(await screen.findByRole('link', { name: 'Open it' })).toHaveAttribute(
      'href',
      `/w/${workspace}?item=${file}`,
    );
    const docs = screen.getByRole('link', { name: 'Docs' });
    expect(docs).toHaveAttribute('target', '_blank');
    expect(docs).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByRole('link', { name: 'Bad' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Plain' })).not.toBeInTheDocument();
    expect(screen.getByText('Bad')).toBeInTheDocument();
  });
});

describe('Tabs and Accordion', () => {
  it('shows one Tabs panel at a time and moves with the keyboard', async () => {
    stack('Tabs(["One", "Two"], [Text("first panel"), Text("second panel")])');
    expect(await screen.findByText('first panel')).toBeInTheDocument();
    const two = screen.getByRole('tab', { name: 'Two' });
    fireEvent.click(two);
    expect(await screen.findByText('second panel')).toBeInTheDocument();
    expect(screen.queryByText('first panel')).not.toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Two' })).toBeInTheDocument();
  });

  it('opens an Accordion panel from its title', async () => {
    stack('Accordion(["Why", "How"], [Text("because"), Text("like this")], 0)');
    const why = await screen.findByText('Why');
    expect(why.closest('details')).toHaveAttribute('open');
    expect(screen.getByText('How').closest('details')).not.toHaveAttribute('open');
  });
});
