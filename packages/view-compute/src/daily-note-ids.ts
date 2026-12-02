// Core's DeterministicProvisioningId protocol: a length prefix for every UTF-8 string and UUID,
// network byte order, then the first 16 SHA-256 bytes with UUID version 8 and RFC variant bits.
async function generations(
  workspace: string,
  purpose: string,
  successorPurpose: string,
  values: string[],
): Promise<string[]> {
  const encoder = new TextEncoder();
  const bytes = workspace.replaceAll('-', '');
  const workspaceId = Uint8Array.from({ length: 16 }, (_, index) =>
    parseInt(bytes.slice(index * 2, index * 2 + 2), 16),
  );
  return Promise.all(
    Array.from({ length: 64 }, async (_, generation) => {
      const parts = [
        encoder.encode(generation === 0 ? purpose : successorPurpose),
        workspaceId,
        ...values.map((value) => encoder.encode(value)),
      ];
      if (generation !== 0) parts.push(encoder.encode(String(generation)));
      const input = new Uint8Array(parts.reduce((size, part) => size + 4 + part.byteLength, 0));
      const lengths = new DataView(input.buffer);
      let offset = 0;
      for (const part of parts) {
        lengths.setUint32(offset, part.byteLength);
        input.set(part, offset + 4);
        offset += 4 + part.byteLength;
      }
      const id = new Uint8Array(await crypto.subtle.digest('SHA-256', input)).subarray(0, 16);
      id[6] = ((id[6] ?? 0) & 15) | 128;
      id[8] = ((id[8] ?? 0) & 63) | 128;
      const hex = Array.from(id, (byte) => byte.toString(16).padStart(2, '0')).join('');
      return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20),
      ].join('-');
    }),
  );
}

export function dailyNoteIds(workspace: string, day: string): Promise<string[]> {
  return generations(
    workspace,
    'nix:provisioning:dated-daily-note:v1',
    'nix:provisioning:dated-daily-note-successor:v1',
    [day],
  );
}

export function dailyRootIds(workspace: string): Promise<string[]> {
  return generations(
    workspace,
    'nix:provisioning:daily-notes-root:v1',
    'nix:provisioning:daily-notes-root-successor:v1',
    [],
  );
}
