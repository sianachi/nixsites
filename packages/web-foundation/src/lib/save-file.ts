/** Saves a blob through the browser's download link. Always true: the browser reports nothing back. */
export function saveFile(blob: Blob, fileName: string): Promise<boolean> {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    return Promise.resolve(true);
  } finally {
    URL.revokeObjectURL(url);
  }
}
