import { MessagesSquare } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { bodyKindIcon } from '../../drive/drive-icons';

describe('bodyKindIcon', () => {
  it('gives a group chat item the chat glyph', () => {
    expect(bodyKindIcon({ type: 'chat', title: 'Planning' })).toBe(MessagesSquare);
  });
});
