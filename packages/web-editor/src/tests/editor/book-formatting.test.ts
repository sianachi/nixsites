import { nixEditingExtensions } from '@nix/editor-schema';
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

function open(content: string): Editor {
  return new Editor({ extensions: nixEditingExtensions, content });
}

describe('long-form formatting', () => {
  it('toggles superscript and subscript against each other', () => {
    const editor = open('<p>x</p>');
    editor.commands.selectAll();
    editor.commands.toggleSuperscript();
    expect(editor.isActive('superscript')).toBe(true);
    editor.commands.toggleSubscript();
    expect(editor.isActive('subscript')).toBe(true);
    expect(editor.isActive('superscript')).toBe(false);
    editor.destroy();
  });

  it('keeps headings 4 to 6 and pasted <sup>/<sub>', () => {
    const editor = open('<h4>a</h4><h5>b</h5><h6>c</h6><p>H<sub>2</sub>O x<sup>2</sup></p>');
    const json = JSON.stringify(editor.getJSON());
    for (const level of [4, 5, 6]) expect(json).toContain(`"level":${String(level)}`);
    expect(json).toContain('"type":"subscript"');
    expect(json).toContain('"type":"superscript"');
    editor.destroy();
  });

  it('offers toggleHeading for every level up to six', () => {
    const editor = open('<p>x</p>');
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      expect(editor.can().toggleHeading({ level }), `level ${String(level)}`).toBe(true);
    }
    editor.destroy();
  });
});
