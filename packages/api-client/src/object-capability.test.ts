import { describe, expect, it } from 'vitest';

import { objectCapabilityUrl } from './object-capability.js';

describe('private object transfers', () => {
  it.each([
    'https://nix.example.org/storage/transfer?cap=opaque',
    'https://objects.example.org/bucket/key?X-Amz-Signature=123%2B456',
    'http://localhost:5173/storage/transfer?cap=opaque',
    'http://nix.localhost:8080/storage/transfer?cap=opaque',
    'http://127.0.0.1:7070/bucket/key',
    'http://[::1]:7070/bucket/key',
  ])('preserves the signed address %s', (value) => {
    expect(objectCapabilityUrl(value).href).toBe(value);
  });

  it.each([
    'ftp://localhost/private',
    'file://localhost/private',
    'ws://127.0.0.1/private',
    'http://localhost.example.org/private',
    'http://objects.example.org/private',
    'https://name:pass@objects.example.org/private',
  ])('rejects an insecure or credentialed address %s', (value) => {
    expect(() => objectCapabilityUrl(value)).toThrow(TypeError);
  });
});
