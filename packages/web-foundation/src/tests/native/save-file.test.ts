import { afterEach, describe, expect, it, vi } from 'vitest';

import { saveFile } from '../../native/save-file';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('saving a file', () => {
  it('keeps the blob available until the Files picker returns', async () => {
    const revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:test/file', revokeObjectURL: revoke });
    const postMessage = vi.fn().mockResolvedValue(false);
    vi.stubGlobal('webkit', { messageHandlers: { nixFileExport: { postMessage } } });

    const saved = saveFile(new Blob(['cached']), 'note.txt');
    expect(postMessage).toHaveBeenCalledWith({ url: 'blob:test/file', fileName: 'note.txt' });
    expect(revoke).not.toHaveBeenCalled();
    await expect(saved).resolves.toBe(false);
    expect(revoke).toHaveBeenCalledWith('blob:test/file');
  });

  it('uses the browser download link when the shell does not provide a picker', async () => {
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
