import { afterEach, describe, expect, it, vi } from 'vitest';

import { saveFile } from '../../lib/save-file';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('saving a file', () => {
  it('uses the browser download link', async () => {
    const revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:test/file', revokeObjectURL: revoke });
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.download).toBe('note.txt');
      expect(this.getAttribute('href')).toBe('blob:test/file');
    });
    await expect(saveFile(new Blob(['cached']), 'note.txt')).resolves.toBe(true);
    expect(clicked).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:test/file');
  });
});
