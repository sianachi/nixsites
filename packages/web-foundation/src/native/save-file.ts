interface FileExportBridge {
  postMessage(request: { url: string; fileName: string }): Promise<boolean>;
}

/** The iOS shell presents Files and replies after the user saves or cancels. */
export async function saveFile(blob: Blob, fileName: string): Promise<boolean> {
  const { webkit } = globalThis as {
    webkit?: { messageHandlers?: { nixFileExport?: FileExportBridge } };
  };
  const url = URL.createObjectURL(blob);
  try {
    const bridge = webkit?.messageHandlers?.nixFileExport;
    if (bridge !== undefined) return await bridge.postMessage({ url, fileName });
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}
