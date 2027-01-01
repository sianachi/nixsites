import { Extension, type Editor, type JSONContent } from '@tiptap/core';
import { history, redo, undo } from '@tiptap/pm/history';
import { EditorContent, useEditor } from '@tiptap/react';
import { documentToMarkdown, markdownToDocument } from '@nix/markdown';
import { proseRoot } from '@nix/web-editor/editor/prose';
import { readingExtensions } from '@nix/web-editor/editor/reading-extensions';
import { Button, Icon, Text, cn } from '@nix/ui';
import { Bold, Italic, Heading2, List, ListChecks, Quote, Slash } from 'lucide-react';
import { useState, type ReactNode } from 'react';

// Keep a pasted or imported document local. A remote image must never be fetched.
const extensions = [
  ...readingExtensions.map((ext) =>
    ext.name === 'image'
      ? ext.extend({
          renderHTML() {
            return ['span', {}, 'Image omitted in preview'];
          },
          parseHTML() {
            return [];
          },
        })
      : ext.name === 'link'
        ? ext.extend({
            renderHTML() {
              return ['span', { class: 'underline' }, 0];
            },
          })
        : ext,
  ),
  Extension.create({
    name: 'sampleHistory',
    addProseMirrorPlugins: () => [history()],
    addKeyboardShortcuts() {
      return {
        'Mod-z': () => undo(this.editor.state, this.editor.view.dispatch),
        'Mod-Shift-z': () => redo(this.editor.state, this.editor.view.dispatch),
        'Mod-y': () => redo(this.editor.state, this.editor.view.dispatch),
      };
    },
  }),
];

const blocks = [
  {
    name: 'Heading',
    icon: Heading2,
    run: (ed: Editor) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  { name: 'List', icon: List, run: (ed: Editor) => ed.chain().focus().toggleBulletList().run() },
  {
    name: 'Checklist',
    icon: ListChecks,
    run: (ed: Editor) => ed.chain().focus().toggleTaskList().run(),
  },
  { name: 'Quote', icon: Quote, run: (ed: Editor) => ed.chain().focus().toggleBlockquote().run() },
];
const formats = [
  { name: 'Bold', icon: Bold, run: (ed: Editor) => ed.chain().focus().toggleBold().run() },
  { name: 'Italic', icon: Italic, run: (ed: Editor) => ed.chain().focus().toggleItalic().run() },
  ...blocks,
];

export default function Note({
  source,
  edit,
}: {
  source: string;
  edit?: (body: string) => void;
}): ReactNode {
  const [initial] = useState(() => markdownToDocument(source));
  const [menu, setMenu] = useState(false);
  const editor = useEditor({
    extensions,
    editable: !!edit,
    injectCSS: false,
    content: initial.ok
      ? (initial.doc as JSONContent)
      : {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: source }] }],
        },
    editorProps: {
      attributes: {
        class: cn(
          proseRoot,
          'max-w-none rounded-md focus:outline-none',
          edit && 'min-h-44 cursor-text p-2 hover:bg-surface/60 focus:bg-surface/60',
        ),
        ...(edit
          ? { role: 'textbox', 'aria-label': 'Note body', 'aria-multiline': 'true' }
          : { role: 'document', 'aria-label': 'Page preview' }),
      },
      handleKeyDown(view, event) {
        if (event.key === 'Escape' && menu) {
          setMenu(false);
          return true;
        }
        if (
          event.key === '/' &&
          !event.metaKey &&
          !event.ctrlKey &&
          view.state.selection.$from.parentOffset === 0
        ) {
          setMenu(true);
          return true;
        }
        if (menu) setMenu(false);
        return false;
      },
      handleDrop: (_view, event) => !!event.dataTransfer?.files.length,
    },
    onUpdate: ({ editor: instance }) => {
      edit?.(documentToMarkdown(instance.getJSON()).markdown);
    },
  });

  return (
    <>
      {edit ? (
        <div className="mb-2 flex flex-wrap gap-1 border-b border-divider pb-2">
          {formats.map(({ name, icon, run }) => (
            <Button
              key={name}
              variant="subtle"
              className="size-(--control-lg)"
              aria-label={name}
              title={name}
              onClick={() => {
                setMenu(false);
                run(editor);
              }}
            >
              <Icon icon={icon} size="sm" />
            </Button>
          ))}
          <Button
            variant="ghost"
            title="Slash commands"
            aria-label="Slash commands"
            className="size-(--control-lg)"
            aria-expanded={menu}
            onClick={() => {
              setMenu(!menu);
            }}
          >
            <Icon icon={Slash} size="sm" />
          </Button>
        </div>
      ) : null}
      {menu ? (
        <div
          role="group"
          aria-label="Insert a block"
          className="mb-2 flex flex-wrap gap-1 rounded-md border border-divider bg-surface p-1"
        >
          {blocks.map(({ name, icon, run }) => (
            <Button
              key={name}
              variant="ghost"
              onClick={() => {
                setMenu(false);
                run(editor);
              }}
            >
              <Icon icon={icon} size="sm" />
              {name}
            </Button>
          ))}
        </div>
      ) : null}
      {!initial.ok ? (
        <Text as="p" variant="bodySmall" tone="muted">
          Showing the source because this Markdown could not be parsed.
        </Text>
      ) : null}
      <EditorContent editor={editor} className="min-w-0 overflow-auto wrap-anywhere" />
    </>
  );
}
